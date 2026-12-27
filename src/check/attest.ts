// Review attestations (spec §7.6). impeccable's reviews and the kit's unslop review are LLM reviews that CI can't run,
// so the skill records that they ran in `.izzy-ds/reviews/<kebab>.json`: the commands, the date, the impeccable version,
// the P0/P1 counts and a digest of the reviewed context. The check (attest-check.ts) recomputes the context and calls
// the record stale once any of it changed.
//
// What a record is: a claim, by whoever ran `izzy-ds attest` (a person or an agent), that the review sequence ran over
// exactly this context with no P0 or P1 finding left. Nothing in it proves the review ran: the command can't see the
// review, and anyone with write access can run it or write the file. What it does prove, by the digest, is which
// context the claim was made about, so a later change to that context can't hide behind an old claim. The accountable
// step is human: CODEOWNERS on `.izzy-ds/reviews/` and the implementation paths, with branch protection (spec §7.6).
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { TOKEN_NAME } from '../core/names.js';
import { isRepoPath, sha256 } from '../core/safe-fs.js';
import type { ResolvedSet, Spec } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { kebabName, SPEC_NAME } from '../spec/parse.js';
import { canonicalJson, type Digester } from './digest.js';
import { galleryGlobs } from './files.js';
import { gapMessage } from './gaps.js';
import { repoPaths, walkRepoWhole, WalkGapError } from '../core/glob.js';
import { CLOSURE_PLATFORMS, type DependencyGraph } from './graph.js';
import { builtPlatforms, PLATFORM_ORDER, type PreparedAdapter } from './prepare.js';
import type { CheckUnitResult } from '../core/types.js';
import { readReviewFile, ReviewFileError, reviewReadProblem } from './review-file.js';
import { tokenValueDigests } from './token-values.js';
import { readJsonSource } from '../lifecycle/json.js';

export const REVIEWS_DIR = '.izzy-ds/reviews';

export type ReviewCommand = 'harden' | 'audit' | 'audit.native' | 'unslop' | 'polish';
const REVIEW_COMMANDS = ['harden', 'audit', 'audit.native', 'unslop', 'polish'] as const;

export interface AttestationContext {
  digest: string;
  files: Record<string, string>;
  tokens: Record<string, string>;
  children: Record<string, string>;
}
export interface Attestation {
  version: 1;
  spec: string;
  date: string; // YYYY-MM-DD
  impeccable: string; // x.y.z
  commands: ReviewCommand[];
  findings: { p0: number; p1: number };
  context: AttestationContext;
}

export class AttestationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'AttestationError';
    this.field = field;
  }
}

// by UTF-16 code unit, never the locale: what is stored and digested must be the same on every machine
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedRecord = (rec: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(rec).sort(([a], [b]) => compare(a, b)));

/** '.izzy-ds/reviews/<kebabName(name)>.json'. */
export function reviewPath(nameOrSpec: string | Spec): string {
  return `${REVIEWS_DIR}/${kebabName(typeof nameOrSpec === 'string' ? nameOrSpec : nameOrSpec.name)}.json`;
}

/** Two-space JSON with one final newline, keys in the order of the Attestation type. */
export function serializeAttestation(a: Attestation): string {
  const ordered: Attestation = {
    version: a.version,
    spec: a.spec,
    date: a.date,
    impeccable: a.impeccable,
    commands: [...a.commands],
    findings: { p0: a.findings.p0, p1: a.findings.p1 },
    context: { digest: a.context.digest, files: sortedRecord(a.context.files), tokens: sortedRecord(a.context.tokens), children: sortedRecord(a.context.children) },
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** The audits the platforms need: `audit` for web, `audit.native` for iOS or Android. */
export function auditsFor(platforms: Platform[]): ReviewCommand[] {
  const out: ReviewCommand[] = [];
  if (platforms.includes('web')) out.push('audit');
  if (platforms.includes('ios') || platforms.includes('android')) out.push('audit.native');
  return out;
}

/** Exactly `harden`, the audits, `unslop`, `polish`, the audits again (spec §7.6). Throws AttestationError('commands'). */
export function validateCommands(commands: string[], platforms: Platform[]): ReviewCommand[] {
  const audits = auditsFor(platforms);
  const expected: ReviewCommand[] = ['harden', ...audits, 'unslop', 'polish', ...audits];
  if (commands.length !== expected.length || commands.some((c, i) => c !== expected[i])) {
    throw new AttestationError('commands', `expected the review sequence "${expected.join(' ')}", got "${commands.join(' ')}"`);
  }
  return expected;
}

export interface ContextInput {
  root: string;
  config: Config;
  spec: Spec;
  specs: Spec[];
  graph: DependencyGraph;
  resolved: ResolvedSet;
  digester: Digester;
}

// What the reviewed context leaves out, on every built platform: the generated files and the translations.
const contextExcludes = (config: Config): string[] =>
  builtPlatforms(config).flatMap((p) => [...config.platforms[p]!.generated, ...config.platforms[p]!.translations]);

/**
 * The reviewed context of `spec` over its platforms built here (spec §7.6): the spec, the foundations specs, PRODUCT.md,
 * DESIGN.md, each platform's implementation closure and gallery files (as the graph has them), less every built
 * platform's generated and translation files (never the spec itself); the resolved values of the tokens it allows; and the review files of its
 * direct built-from children. Every key is repo-relative and every order is by code unit, so the same tree gives the
 * same digest in any folder, on any machine.
 */
export async function computeContext(input: ContextInput): Promise<AttestationContext> {
  const { root, config, spec, graph, resolved, digester } = input;
  const layout = homeLayout(config);
  const built = builtPlatforms(config);
  const platforms = PLATFORM_ORDER.filter((p) => built.includes(p) && spec.platforms.includes(p));
  const exclude = contextExcludes(config);

  const paths = new Set<string>([spec.file, layout.product, layout.design]);
  // a digest over some of the foundations would record a review of all of them (issue #121)
  const foundations = await walkRepoWhole(root, [path.posix.join(layout.foundations, '**/*.md')]).catch((err: unknown) => {
    throw err instanceof WalkGapError ? new AttestationError('foundations', err.gaps.map((g) => gapMessage(g)).join('\n')) : err;
  });
  for (const f of foundations.files) paths.add(f);
  const component = Object.hasOwn(graph.components, spec.name) ? graph.components[spec.name] : undefined;
  for (const p of platforms) {
    const inputs = component?.inputs[p];
    if (!inputs) continue;
    for (const f of [...inputs.implementation, ...inputs.galleries]) paths.add(f);
  }
  // the spec itself is always kept: a generated or translations glob that covers it must not take it out, or editing
  // its rendered exceptions would leave the record current (review finding 13 of #160)
  const inRepo = repoPaths(root, graph);
  const kept = [...paths].filter((f) => f === spec.file || !inRepo.leavesOut(f, exclude)).sort(compare);
  const digests = await Promise.all(kept.map((f) => digester(f)));
  // own entries (Object.fromEntries), never `obj[key] =`: a path named `__proto__` would hit the inherited setter
  const files: Record<string, string> = Object.fromEntries(kept.map((f, i) => [f, digests[i]!]));

  const tokens = tokenValueDigests(resolved, platforms.flatMap((p) => spec.tokens[p] ?? []));

  // direct children only, so a built-from cycle can't loop; a dangling name reads a file that isn't there: 'missing'
  const names = [...new Set(spec.builtFrom)].sort(compare);
  // through the one review-file accessor (real folders, exact spelling, capped): a record that can't be read safely
  // leaves the context unknown, so it throws rather than digest as 'missing'
  const childDigests = await Promise.all(
    names.map(async (n) => {
      const rel = reviewPath(n);
      const read = await readReviewFile(root, rel);
      if (read.kind === 'ok') return sha256(read.bytes);
      if (read.kind === 'missing') return 'missing';
      throw new ReviewFileError(`the record of built-from child ${n} can't be read: ${reviewReadProblem(rel, read)}`);
    }),
  );
  const children: Record<string, string> = Object.fromEntries(names.map((n, i) => [n, childDigests[i]!]));

  return { digest: sha256(canonicalJson({ files, tokens, children })), files, tokens, children };
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const digest = z.string().regex(DIGEST, 'must be sha256:<64 lower-case hex>');
const fileDigest = z.string().refine((s) => s === 'missing' || DIGEST.test(s), "must be sha256:<64 lower-case hex> or 'missing'");
// A string-to-string dictionary whose every own key survives: z.record drops a `__proto__` key, and building the result
// with `obj[key] =` would hit the inherited setter. Keys are checked by `keyOk`, values by `value`.
function dict(keyOk: (k: string) => boolean, keyMessage: string, value: z.ZodType<string>) {
  return z.unknown().transform((raw, ctx): Record<string, string> => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      ctx.addIssue({ code: 'custom', message: 'must be an object' });
      return z.NEVER;
    }
    const out: [string, string][] = [];
    for (const [k, v] of Object.entries(raw)) {
      if (!keyOk(k)) {
        ctx.addIssue({ code: 'custom', path: [k], message: keyMessage });
        continue;
      }
      const parsed = value.safeParse(v);
      if (!parsed.success) ctx.addIssue({ code: 'custom', path: [k], message: parsed.error.issues[0]!.message });
      else out.push([k, parsed.data]);
    }
    return Object.fromEntries(out);
  });
}
const count = z.number().int('must be a whole number').min(0, 'must be 0 or more');

const attestationSchema = z.strictObject({
  version: z.literal(1),
  spec: z.string().regex(SPEC_NAME, 'must be a spec name (PascalCase)'),
  date: z.iso.date('must be a YYYY-MM-DD date'),
  impeccable: z.string().regex(/^\d+\.\d+\.\d+$/, 'must be an exact version x.y.z'),
  commands: z.array(z.enum(REVIEW_COMMANDS)).min(1, 'must list the review commands run'),
  findings: z.strictObject({ p0: count, p1: count }),
  context: z.strictObject({
    digest,
    files: dict((k) => isRepoPath(k), 'must be a repo-relative POSIX path', fileDigest),
    tokens: dict((k) => TOKEN_NAME.test(k), 'must be a token name', digest),
    children: dict((k) => SPEC_NAME.test(k), 'must be a spec name', fileDigest),
  }).superRefine((c, ctx) => {
    // the digest a reader trusts must be the one of the maps it reads beside it
    if (c.digest !== sha256(canonicalJson({ files: c.files, tokens: c.tokens, children: c.children }))) {
      ctx.addIssue({ code: 'custom', path: ['digest'], message: 'is not the digest of the files, tokens and children recorded with it (edited by hand?)' });
    }
  }),
});

// The cross-plan zod field rule (Task 1): an unknown key names the key itself; an empty path is '(root)'.
function fieldOf(issue: z.core.$ZodIssue): string {
  const p = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0] ?? ''] : issue.path;
  const field = p.map(String).join('.');
  return field === '' ? '(root)' : field;
}

// At most three paths, within a display budget (PR #56 review round 1, Z09): the message repeats for every affected
// attestation, and a deep path can be long. The graph keeps every path whole.
const SHOWN_UNRESOLVED = 3;
const SHOWN_CHARS = 200; // code points, for the paths and their separators together
const PATH_MAX = 120;
const PATH_HEAD = 40; // the head says where the path starts, the tail keeps its file name
// A path past PATH_MAX as its head, `…` and its tail, cut by code point so no character is split.
function shownPath(file: string): string {
  const points = Array.from(file);
  if (points.length <= PATH_MAX) return file;
  return `${points.slice(0, PATH_HEAD).join('')}…${points.slice(points.length - (PATH_MAX - PATH_HEAD - 1)).join('')}`;
}
function unresolvedIn(files: readonly string[]): string {
  if (files.length === 0) return '';
  const shown: string[] = [];
  for (const file of files.slice(0, SHOWN_UNRESOLVED)) {
    const s = shownPath(file);
    // code points throughout, the first path and each separator included (PR #56 review round 2, Y11); shownPath keeps
    // any one path within PATH_MAX, so the first always fits
    if (Array.from([...shown, s].join(', ')).length > SHOWN_CHARS) break;
    shown.push(s);
  }
  const more = files.length > shown.length ? `, and ${files.length - shown.length} more` : '';
  return `: unresolved in ${shown.join(', ')}${more}`;
}

/**
 * Why the reviewed context of a spec listing `platforms` can't be computed (review round 1, A02, A03): each platform
 * whose adapter resolves import closures (CLOSURE_PLATFORMS) but left it unresolved in `graph`, as `<platform>: <why>`.
 * Its own-file fallback would leave out what the implementation imports, so a review would silently cover less than it
 * claims. A platform with no dependency resolution at all (iOS and Android in v1) keeps the own-file context.
 */
export function unverifiedClosures(
  graph: DependencyGraph,
  platforms: readonly Platform[],
  prepared: { ready: readonly PreparedAdapter[]; errors: readonly CheckUnitResult[] },
): string[] {
  const out: string[] = [];
  for (const p of PLATFORM_ORDER) {
    if (!platforms.includes(p) || !CLOSURE_PLATFORMS.includes(p) || !graph.closureless.includes(p)) continue;
    const failed = prepared.errors.find((e) => e.scope === p);
    const pa = prepared.ready.find((r) => r.platform === p);
    const why = failed
      ? (failed.detail ?? `${failed.unit} failed`)
      : pa === undefined
        ? 'no adapter was prepared for it'
        : !pa.onHost
          ? `its adapter runs on ${pa.adapter.hosts?.join(', ') ?? 'other hosts'}, not on this one`
          : `its adapter could not resolve every import closure${unresolvedIn(graph.unresolvedFiles[p] ?? [])} (a computed import, an alias it cannot follow or a file it cannot parse), so the reviewed files are unknown`;
    out.push(`${p}: ${why}`);
  }
  return out;
}

/**
 * What nobody could look at in the reviewed context of `spec`: the message of each gap of the graph where one of its own
 * gallery files could be, less what the context leaves out (contextExcludes). A gap elsewhere (the translations, another
 * component's galleries, the source globs) holds no file the context digests; one that hides an import leaves the closure
 * unresolved, which unverifiedClosures says. For a folder, an exclusion counts only where it repeats a gallery glob word
 * for word: the context matches each file by itself, so any other may leave one there (a dotfile under `<folder>/**`).
 */
export function unreadContext(graph: DependencyGraph, spec: Spec, platforms: readonly Platform[]): string[] {
  const exclude = contextExcludes(graph.config);
  const paths = repoPaths(graph.root, graph);
  return graph.gaps
    .filter(({ platform, gap }) => {
      if (!platforms.includes(platform)) return false;
      const globs = galleryGlobs(graph.config.platforms[platform]!.galleries, spec.name);
      return gap.kind === 'file'
        ? paths.matches(gap.path, globs) && !paths.leavesOut(gap.path, exclude)
        : paths.reaches(gap.path === '.' ? '' : gap.path, globs.filter((g) => !exclude.includes(g)));
    })
    .map(({ unit }) => unit.detail!);
}

/** A record as stored. Throws AttestationError naming the field. */
export function parseAttestation(json: string): Attestation {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new AttestationError('(root)', `not valid JSON: ${(err as Error).message}`);
  }
  // JSON.parse keeps the last copy of a repeated key and other readers the first, so `"p1": 1, "p1": 0` would read as
  // two different records: refused at any depth (review round 1, A08), with the repository's duplicate-aware reader
  const source = readJsonSource(json);
  if (!source.ok) {
    throw new AttestationError('(root)', source.reason === 'duplicate-key' ? 'repeats a key, which different JSON readers read differently' : `is not readable JSON (${source.reason})`);
  }
  const parsed = attestationSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0] as z.core.$ZodIssue;
    throw new AttestationError(fieldOf(first), first.message);
  }
  return parsed.data as Attestation;
}

/** The sorted labels `file:<path>`, `token:<name>`, `child:<Name>` whose digest differs or that one side lacks. */
export function changedInputs(recorded: AttestationContext, current: AttestationContext): string[] {
  const out: string[] = [];
  const diff = (label: string, a: Record<string, string>, b: Record<string, string>) => {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = Object.hasOwn(a, k) ? a[k] : undefined;
      const y = Object.hasOwn(b, k) ? b[k] : undefined;
      if (x !== y) out.push(`${label}:${k}`);
    }
  };
  diff('file', recorded.files, current.files);
  diff('token', recorded.tokens, current.tokens);
  diff('child', recorded.children, current.children);
  return out.sort(compare);
}
