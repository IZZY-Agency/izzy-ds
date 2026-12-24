// SwiftLint as the source stage runs it (Plan 5 Task 5), with facts from real runs of the pinned 0.65.1 (evidence in
// the ios-source ledger):
// - the argument list is fixed: `lint --strict --no-cache --quiet --reporter json --config <kit config> --only-rule
//   <id>… -- <files…>`. With `--config` the project's own `.swiftlint.yml` files, at the root or nested, are not read.
//   `--` ends the options, so a file whose name starts with `-` is a path;
// - exit 0 prints `[]` (with blank lines), exit 2 prints the violations; a clean run, a run with findings, a file with
//   a Swift syntax error and a file name with a space and a non-ASCII letter all leave stderr empty;
// - a rule SwiftLint could not load (an invalid custom rule) is a stderr warning and the run still exits 0 or 2 without
//   it, so anything on stderr makes the run an error; a missing file is exit 1; no Xcode is a sourcekitd abort (a shell
//   reports 133; Node reports SIGTRAP); an unreadable config is exit 134.
// Each finding's `file` is untrusted text: it becomes a unit's file only once it resolves inside the repository's real
// root to a file of the chunk that reported it.
// A clean report says nothing about which files SwiftLint read (a missing file is exit 0, `[]`, silent): inputs.ts finds
// the files it would skip before the run, and each file's identity is compared after its chunk.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { walkRealPath } from '../../../check/real-path.js';
import { reportedToAbsolute, resolveToolPath } from '../../../check/tool-paths.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { makeScratchDir, readTextCapped, writeFileSafe } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { IosToolError, resolveDeveloperDir, resolveSwiftLint, SWIFTLINT_BIN, toolEnv, verifySwiftLint } from '../toolchain.js';
import { howItEnded, SOURCE_TOOL_TIMEOUT_MS } from './checker.js';
import { CHANGED_DURING_CHECK, fileIdentity, sameIdentity, type FileIdentity } from './inputs.js';
import { IZZY_SWIFTLINT_RULES, lintRule, swiftlintConfigYaml } from './swiftlint-config.js';
import { clean, ownOf } from '../tool-output.js';

export const SWIFTLINT_VERSION = '0.65.1';
export const SWIFTLINT_CONFIG = '.izzy-ds/cache/ios/swiftlint.yml';
export const SWIFTLINT_CHUNK = 200;
const TOOLS_PACKAGE = '.izzy-ds/ios/tools';
const MAX_STDERR_LINES = 10;
const MAX_LINE_CHARS = 500;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;

export interface SwiftLintTool { path: string; developerDir: string }

/** The pinned SwiftLint for `developerDir`, or IosToolError('swiftlint', …) saying how to get it. */
export async function pinnedSwiftLint(root: string, developerDir: string, deps: IosDeps): Promise<SwiftLintTool> {
  const s = await resolveSwiftLint(root, developerDir, deps);
  if (s.version !== SWIFTLINT_VERSION) {
    throw new IosToolError('swiftlint', `${SWIFTLINT_BIN} is SwiftLint ${s.version}, and izzy-ds needs ${SWIFTLINT_VERSION}: run swift package --package-path ${TOOLS_PACKAGE} resolve`);
  }
  return { path: s.path, developerDir };
}

const violationSchema = (v: unknown): v is { file: string; line: number; reason: string; rule_id: string } => {
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.file === 'string' && typeof o.line === 'number' && Number.isInteger(o.line) && o.line > 0
    && typeof o.reason === 'string' && typeof o.rule_id === 'string';
};

function stderrLines(stderr: string): string {
  const lines = stderr.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
  const shown = lines.slice(0, MAX_STDERR_LINES).map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l));
  return shown.join('\n') + (lines.length > MAX_STDERR_LINES ? `\n… ${lines.length - MAX_STDERR_LINES} more lines` : '');
}

const HOW_TO_SEE = `run SwiftLint by hand with the config izzy-ds check writes (swiftlint lint --config ${SWIFTLINT_CONFIG} <file>) to see why; izzy-ds judges these files only once it runs cleanly`;

/**
 * Writes the kit's SwiftLint config, or IosToolError('swiftlint', …) saying what to do (review codex-1, V10).
 * writeFileSafe refuses a link at the file but follows a link at a folder on the way that stays inside the repository
 * (evidence/codex-1/V10-safe-fs-probe.txt); walkRealPath refuses that one first.
 */
async function writeConfig(root: string): Promise<void> {
  const fix = `remove what is at ${SWIFTLINT_CONFIG} or on its way (izzy-ds writes there only through real folders) and make the folder writable`;
  try {
    const walked = await walkRealPath(root, path.posix.dirname(SWIFTLINT_CONFIG), 'folder');
    if (walked.kind === 'refused') {
      throw new IosToolError('swiftlint', `izzy-ds could not write its SwiftLint config ${SWIFTLINT_CONFIG}: ${walked.at} is ${walked.problem === 'symlink' ? 'a symbolic link' : walked.problem === 'spelling' ? `spelled ${JSON.stringify(walked.name)} on disk` : 'not a folder'}; ${fix}`);
    }
    await writeFileSafe(root, SWIFTLINT_CONFIG, swiftlintConfigYaml());
  } catch (err) {
    if (err instanceof IosToolError) throw err;
    throw new IosToolError('swiftlint', `izzy-ds could not write its SwiftLint config ${SWIFTLINT_CONFIG} (${(err as Error).message}); ${fix}`);
  }
}

/** Splits a list into chunks of at most `size`, keeping every item once and in order. */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface SwiftLintResult {
  findings: Finding[];
  // paths SwiftLint reported that are not a file of the chunk that reported them, each with what it is
  unplaced: string[];
  // files whose lint verdict this run can't vouch for (their chunk's report named another file, or the file changed
  // while it was checked) → why; such a file is never `pass`
  unproven: Map<string, string>;
}

const OTHER_FILE = `SwiftLint's report for the files linted with this one named a file it was not given, so its verdict on them can't be trusted (see ios:source:swiftlint:paths)`;

/**
 * Runs SwiftLint over `files` (repo-relative) in chunks of SWIFTLINT_CHUNK and maps its violations to findings. A run
 * that did not end as SwiftLint ends a lint (exit 0 or 2, nothing on stderr, JSON on stdout) throws
 * IosToolError('swiftlint', …). A report naming a file outside its own chunk makes that chunk's files unproven. When
 * `identities` (inputs.ts) is given, each file of a chunk is compared with it after the chunk: a file that changed is
 * unproven.
 */
export async function lintFiles(
  ctx: Pick<AdapterContext<IosOptions>, 'root' | 'readOnly'>, files: string[], tool: SwiftLintTool, deps: IosDeps, realRoot: string,
  identities?: ReadonlyMap<string, FileIdentity>,
): Promise<SwiftLintResult> {
  if (!ctx.readOnly || files.length === 0) return lintWith(ctx.root, SWIFTLINT_CONFIG, ctx, files, tool, deps, realRoot, identities);
  // a run that writes nothing into the project (issue #172): the config is in a temp folder of this run's own
  const scratch = await makeScratchDir('izzy-ds-swiftlint-', ctx.root).catch((err: unknown) => {
    throw new IosToolError('swiftlint', `SwiftLint was not run: its config has no place outside the project: ${(err as Error).message}`);
  });
  try {
    return await lintWith(scratch.dir, path.join(scratch.dir, SWIFTLINT_CONFIG), ctx, files, tool, deps, realRoot, identities);
  } finally {
    await scratch.remove();
  }
}

/** lintFiles with the kit's config written under `configRoot` and given to SwiftLint as `config`. */
async function lintWith(
  configRoot: string, config: string, ctx: Pick<AdapterContext<IosOptions>, 'root'>, files: string[], tool: SwiftLintTool, deps: IosDeps, realRoot: string,
  identities?: ReadonlyMap<string, FileIdentity>,
): Promise<SwiftLintResult> {
  const unproven = new Map<string, string>();
  if (files.length === 0) return { findings: [], unplaced: [], unproven };
  const env = toolEnv(tool.developerDir, deps.env);
  const only = IZZY_SWIFTLINT_RULES.flatMap((r) => ['--only-rule', r.id]);
  const findings: Finding[] = [];
  const unplaced: string[] = [];
  const lines = new Map<string, string[] | null>();
  for (const chunk of chunks(files, SWIFTLINT_CHUNK)) {
    const asked = new Set(chunk);
    let foreign = false;
    const args = ['lint', '--strict', '--no-cache', '--quiet', '--reporter', 'json', '--config', config, ...only, '--', ...chunk];
    // the executable is the pinned one at every spawn, not only at the probe, and the path hashed is the path run (W07);
    // the config is the kit's text at every launch, whatever a launch before it left in the cache (review codex-1 R04)
    await writeConfig(configRoot);
    const bin = await verifySwiftLint(ctx.root, deps);
    const r = await deps.exec(bin, args, { cwd: ctx.root, env, timeoutMs: SOURCE_TOOL_TIMEOUT_MS });
    const ended = r.code === 0 || r.code === 2;
    if (!ended || r.timedOut || r.overflowed) {
      const said = stderrLines(clean(r.stderr, ownOf([realRoot, ctx.root], env))); // cleaned before a line is cut
      throw new IosToolError('swiftlint', `SwiftLint ${howItEnded(r, SOURCE_TOOL_TIMEOUT_MS)}${said === '' ? '' : `:\n${said}`}\n${HOW_TO_SEE}`);
    }
    if (r.stderr !== '') {
      throw new IosToolError('swiftlint', `SwiftLint exited ${r.code} but wrote to stderr, so some of its rules may not have run:\n${stderrLines(clean(r.stderr, ownOf([realRoot, ctx.root], env)))}\n${HOW_TO_SEE}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(r.stdout);
    } catch (err) {
      throw new IosToolError('swiftlint', `SwiftLint printed a report that is not JSON (${(err as Error).message})\n${HOW_TO_SEE}`);
    }
    if (!Array.isArray(raw) || !raw.every(violationSchema)) {
      throw new IosToolError('swiftlint', `SwiftLint printed a report that is not a list of violations\n${HOW_TO_SEE}`);
    }
    if (r.code === 0 && raw.length > 0) throw new IosToolError('swiftlint', `SwiftLint exited 0 with ${raw.length} violations at --strict\n${HOW_TO_SEE}`);
    if (r.code === 2 && raw.length === 0) throw new IosToolError('swiftlint', `SwiftLint exited 2 and reported no violation\n${HOW_TO_SEE}`);
    for (const v of raw) {
      const known = IZZY_SWIFTLINT_RULES.some((k) => k.id === v.rule_id);
      if (!known) throw new IosToolError('swiftlint', `SwiftLint reported rule ${JSON.stringify(v.rule_id)}, which izzy-ds did not ask for\n${HOW_TO_SEE}`);
      const abs = reportedToAbsolute(v.file, realRoot);
      const place = abs.kind === 'absolute' ? await resolveToolPath(realRoot, abs.path) : abs;
      if (place.kind !== 'file' || !asked.has(place.file)) {
        foreign = true;
        const what = place.kind === 'file' ? `${place.file}, a file not linted with the files that reported it`
          : place.kind === 'outside-root' ? `${place.path}, outside the repository`
            : place.kind === 'missing' ? `${place.path}, which does not exist` : place.detail;
        unplaced.push(`${lintRule(v.rule_id)} at ${JSON.stringify(v.file)} line ${v.line}: ${what}`);
        continue;
      }
      if (!lines.has(place.file)) {
        const read = await readTextCapped(ctx.root, place.file, MAX_SOURCE_BYTES).catch(() => null);
        lines.set(place.file, read === null || read.tooLarge ? null : read.text.split(/\r\n|\r|\n/));
      }
      const text = lines.get(place.file)?.[v.line - 1];
      findings.push({
        rule: lintRule(v.rule_id), scope: 'ios', stage: 'source', message: v.reason, file: place.file, line: v.line,
        ...(text === undefined ? {} : { snippet: text.trim() }),
      });
    }
    for (const file of chunk) {
      if (foreign) unproven.set(file, OTHER_FILE);
      else if (identities !== undefined && !sameIdentity(identities.get(file) ?? null, await fileIdentity(ctx.root, file))) {
        unproven.set(file, `${file} ${CHANGED_DURING_CHECK}`);
      }
    }
  }
  return { findings, unplaced, unproven };
}

/** SwiftLint's findings over `files`, resolving the developer dir and the pinned SwiftLint first. */
export async function runSwiftLint(ctx: AdapterContext<IosOptions>, files: string[], deps: IosDeps): Promise<Finding[]> {
  const developerDir = await resolveDeveloperDir(ctx.options, deps);
  const tool = await pinnedSwiftLint(ctx.root, developerDir, deps);
  const r = await lintFiles(ctx, files, tool, deps, await realpath(ctx.root));
  if (r.unplaced.length > 0 || r.unproven.size > 0) throw new IosToolError('swiftlint', `SwiftLint's report can't be trusted: ${[...r.unplaced, ...r.unproven.values()].join('; ')}`);
  return r.findings;
}
