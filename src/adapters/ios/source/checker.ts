// The Swift checker (native/ios/IzzyDSSwiftCheck, Plan 5 Task 3) as the source stage drives it. The request goes on
// stdin and is never written (so `scan` stays read-only, Task 9). The checker's contract, as built: `check --request -`
// reads the request; success is exit 0 with the response JSON on stdout; every failure is one stderr line
// `izzy-ds-swift-check: <message>` and exit 2. Its answer is untrusted text: it is parsed with a strict schema, and a
// finding, a usage entry or a gallery entry for a file it was not asked about, or a file it was asked about with no
// usage entry, makes the whole answer an error.
import { realpath } from 'node:fs/promises';
import { z, type ZodType } from 'zod';
import type { AdapterContext } from '../../../core/adapter.js';
import { NativeIntegrityError, verifiedNativePath } from '../../../core/native.js';
import { isRepoPath } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { IosDeps } from '../deps.js';
import type { ExecResult } from '../exec.js';
import type { IosOptions } from '../options.js';
import { IOS_EMITTED_TYPES } from '../tokens/fold.js';
import { IosToolError, resolveChecker } from '../toolchain.js';
import { clean, ownOf } from '../tool-output.js';

export const SOURCE_TOOL_TIMEOUT_MS = 300_000; // each SwiftLint chunk and each checker call
export const CHECKER_RULES = 'native-dist/ios/rules.json';
export const CHECKER_PROTOCOL = 1;

export interface GalleryEntry { component: string; state: string; file: string; line: number }
export interface CheckerResponse { version: 1; findings: Finding[]; usage: Record<string, string[]>; gallery: GalleryEntry[] }
export interface CheckerRequest { version: 1; root: string; files: string[]; contextFiles: string[]; registry: string[]; rules: string }

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
const absolute = z.string().refine((p) => p.startsWith('/'), { message: 'must be an absolute path' });
const line = z.number().int().positive();

export const checkerRequestSchema: ZodType<CheckerRequest> = z.strictObject({
  version: z.literal(CHECKER_PROTOCOL),
  root: absolute,
  files: z.array(repoPath),
  contextFiles: z.array(repoPath),
  registry: z.array(z.string().min(1)),
  rules: absolute,
});

const findingSchema = z.strictObject({
  rule: z.string().regex(/^ios\/[a-z0-9-]+$/),
  scope: z.literal('ios'),
  stage: z.literal('source'),
  message: z.string(),
  file: repoPath,
  line,
  symbol: z.string(),
  snippet: z.string(),
  suppression: z.strictObject({ marker: z.string(), reason: z.string().optional() }).optional(),
});

export const checkerResponseSchema: ZodType<CheckerResponse> = z.strictObject({
  version: z.literal(CHECKER_PROTOCOL),
  findings: z.array(findingSchema),
  usage: z.record(repoPath, z.array(z.string())),
  gallery: z.array(z.strictObject({ component: z.string(), state: z.string(), file: repoPath, line })),
}) as ZodType<CheckerResponse>;

const MAX_DETAIL_CHARS = 2000;

/** How a tool run ended, when it did not end well. */
export function howItEnded(r: ExecResult, timeoutMs: number): string {
  if (r.timedOut) return `timed out after ${Math.round(timeoutMs / 1000)} s`;
  if (r.overflowed) return 'printed more output than izzy-ds keeps';
  return r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
}

const firstLine = (s: string): string | undefined => {
  const l = s.split(/\r\n|\r|\n/).find((x) => x.trim() !== '');
  return l === undefined ? undefined : l.trim().slice(0, MAX_DETAIL_CHARS);
};

/**
 * Runs `<checker> <sub> <args…>` with `input` on stdin and returns its stdout parsed as JSON. Exit 2, any other non-zero
 * code, a signal, a timeout, an overflow or stdout that is not JSON → IosToolError('checker', …), whose message carries
 * the checker's first stderr line. Tasks 9 (`scan`) and 10 (`entry`, `registry`) use it too.
 */
export async function spawnChecker(sub: 'check' | 'scan' | 'entry' | 'registry', args: string[], deps: IosDeps, cwd: string, input?: string): Promise<unknown> {
  const bin = await resolveChecker(deps);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(deps.env)) if (v !== undefined) env[k] = v;
  const r = await deps.exec(bin, [sub, ...args], { cwd, env, timeoutMs: SOURCE_TOOL_TIMEOUT_MS, ...(input === undefined ? {} : { input }) });
  if (r.code !== 0 || r.timedOut || r.overflowed) {
    const said = firstLine(clean(r.stderr, ownOf([cwd], deps.env))); // cleaned before the line is cut
    throw new IosToolError('checker', `the Swift checker ${howItEnded(r, SOURCE_TOOL_TIMEOUT_MS)}${said === undefined ? '' : `: ${said}`}`);
  }
  try {
    return JSON.parse(r.stdout) as unknown;
  } catch (err) {
    throw new IosToolError('checker', `the Swift checker printed an answer that is not JSON (${(err as Error).message})`);
  }
}

/** The Swift symbols the checker accepts: those of registry tokens DSTokens emits (a cubicBezier token's would not compile). */
export function checkerRegistry(ctx: Pick<AdapterContext<IosOptions>, 'registry'>): string[] {
  const types = new Set<string>(IOS_EMITTED_TYPES);
  return [...new Set(ctx.registry.tokens.filter((t) => types.has(t.type)).map((t) => t.names.ios))].sort();
}

/** The request for one check run: `root` is the repository's real path, so the checker reads the same files we name. */
export async function checkerRequest(
  realRoot: string, files: { inScope: string[]; all: string[] }, registry: string[], deps: IosDeps,
): Promise<CheckerRequest> {
  let rules: string;
  try {
    rules = await verifiedNativePath(CHECKER_RULES, deps.pkgRoot);
  } catch (err) {
    if (err instanceof NativeIntegrityError) throw new IosToolError('checker', `the Swift checker's rules failed their integrity check: ${err.message}`);
    throw err;
  }
  return { version: CHECKER_PROTOCOL, root: realRoot, files: files.inScope, contextFiles: files.all, registry, rules };
}

/** The checker's answer, checked against the request: every file it names must be one it was given. */
export function readCheckerResponse(raw: unknown, request: CheckerRequest): CheckerResponse {
  const parsed = checkerResponseSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new IosToolError('checker', `the Swift checker's answer does not match its contract (at ${issue.path.join('.') || 'the top'}: ${issue.message})`);
  }
  const res = parsed.data;
  const asked = new Set(request.files);
  const context = new Set(request.contextFiles);
  const stray = [
    ...res.findings.filter((f) => !asked.has(f.file!)).map((f) => f.file!),
    ...Object.keys(res.usage).filter((f) => !asked.has(f)),
    ...res.gallery.filter((g) => !context.has(g.file)).map((g) => g.file),
  ];
  if (stray.length > 0) throw new IosToolError('checker', `the Swift checker answered about ${JSON.stringify(stray[0])}, which it was not asked about`);
  // The checker writes a usage entry for every file it checked, an empty list when the file names no token
  // (IzzyDSSwiftCheckCore/Check.swift, runCheck: `usage[source.path] = registrySymbols(…)` for each target). A requested
  // file with no entry was not checked.
  const unchecked = request.files.filter((f) => !Object.hasOwn(res.usage, f));
  if (unchecked.length > 0) {
    throw new IosToolError('checker', `the Swift checker did not report on ${JSON.stringify(unchecked[0])}${unchecked.length > 1 ? ` and ${unchecked.length - 1} more files` : ''}, so izzy-ds can't tell it was checked`);
  }
  return res;
}

export async function runCheckerRequest(request: CheckerRequest, deps: IosDeps, cwd: string): Promise<CheckerResponse> {
  return readCheckerResponse(await spawnChecker('check', ['--request', '-'], deps, cwd, JSON.stringify(request)), request);
}

/** One `check` run over `files.inScope`, with `files.all` as its context. */
export async function runChecker(ctx: AdapterContext<IosOptions>, files: { inScope: string[]; all: string[] }, deps: IosDeps, realRoot?: string): Promise<CheckerResponse> {
  const root = realRoot ?? (await realpath(ctx.root));
  return runCheckerRequest(await checkerRequest(root, files, checkerRegistry(ctx), deps), deps, ctx.root);
}
