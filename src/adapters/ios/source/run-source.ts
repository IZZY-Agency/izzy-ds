// The iOS source stage (Plan 5 Task 5). In order:
// - the copy units over the String Catalogs (copy.ts), at every tier;
// - the tools: the developer dir, the pinned SwiftLint and the verified checker. One that can't be had is one `error`
//   unit `ios:source:<tool>` (`xcode`, `swiftlint`, `checker`) whose detail says what to do, and no per-file unit, so
//   nothing passes without having been checked. The same holds for a tool that fails while it runs;
// - the checker over the in-scope files (the whole source set as context), then SwiftLint over the same files. A
//   SwiftLint finding on a line the checker reports is dropped: the checker is the authority (spec §7.3);
// - one unit per in-scope file, `ios:source:<file>`: `error` when this run can't prove both tools judged the file as it
//   is (inputs.ts: unreadable, not UTF-8, changed or gone during the check; or its SwiftLint chunk reported another
//   file), else `fail` with its findings, else `pass`. Each file that would pass is compared with its identity from
//   before the tools once more just before the units are built. Suppression findings stay in their unit; Plan 2 moves
//   the reasoned ones out. A source refused before the run adds one `ios:source:checker` error: the checker judged the
//   others without it as context. A tool that fails keeps the linked and refused sources' units beside its own;
// - at `pr` and `nightly`, the String Catalog gate's units (catalog/gate.ts), once per run, whatever the tools above
//   gave: the gate reports its own refusals (no macOS, no Xcode, packages not resolved) as units in its own words.
// At `edit` nothing else runs, and only SwiftLint and the checker are spawned (never xcode-select, xcodebuild or xcrun);
// a developer dir the config names is refused there (one `ios:source:xcode` error), because the trust record can't hold
// what SwiftLint loads from it (trust.ts).
// Off macOS nothing is spawned: the stage reports itself `not-run`, as runCheck does for a darwin-only adapter.
import { realpath } from 'node:fs/promises';
import type { AdapterContext } from '../../../core/adapter.js';
import { UnsafePathError } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { CATALOG_BUILD_UNIT, runCatalogGate } from '../catalog/gate.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { IosToolError, resolveChecker, resolveDeveloperDir } from '../toolchain.js';
import { checkerRegistry, checkerRequest, runCheckerRequest } from './checker.js';
import { iosCopyUnits } from './copy.js';
import { iosSourceFiles } from './files.js';
import { CHANGED_DURING_CHECK, fileIdentity, readySwiftFiles, sameIdentity } from './inputs.js';
import { lintFiles, pinnedSwiftLint } from './swiftlint.js';

export const SWIFTLINT_PATHS_UNIT = 'ios:source:swiftlint:paths';
const CHECKER_UNIT = 'ios:source:checker';

const errorUnit = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail });
const toolUnit = (err: IosToolError) => errorUnit(`ios:source:${err.tool}`, err.message);

/**
 * Which checker rules say the same thing as each SwiftLint rule (review codex-1, V04): the six raw-value rules are the
 * checker's `ios/registry-only` (a raw value in a constrained position) and `ios/raw-declaration` (a raw value held in
 * a declaration); `Text(verbatim:)` is `ios/text-verbatim`. Only such a pair on the same line is one finding; any other
 * pair stays two.
 */
const RAW = Object.freeze(['ios/registry-only', 'ios/raw-declaration']);
export const SAME_MEANING: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'ios/lint-color-literal': RAW,
  'ios/lint-font-size': RAW,
  'ios/lint-raw-padding': RAW,
  'ios/lint-raw-frame': RAW,
  'ios/lint-raw-radius': RAW,
  'ios/lint-raw-spacing': RAW,
  'ios/lint-text-verbatim': Object.freeze(['ios/text-verbatim']),
});

/** The SwiftLint findings that remain once the checker's own are in: none with a same-meaning checker finding on its line. */
export function dedupe(checker: Finding[], swiftlint: Finding[]): Finding[] {
  const key = (file: string | undefined, line: number | undefined, rule: string) => `${file}\u0000${line}\u0000${rule}`;
  const seen = new Set(checker.map((f) => key(f.file, f.line, f.rule)));
  return swiftlint.filter((f) => {
    const same = SAME_MEANING[f.rule] ?? [];
    return !same.some((rule) => seen.has(key(f.file, f.line, rule)));
  });
}

/**
 * At `edit` the developer dir comes only from the environment or the default (Task 11 trust ruling; with the option set,
 * only from DEVELOPER_DIR, which the refusal below asks for): SwiftLint loads
 * sourcekitd from it, and what that loads from a developer dir the repository names can't be listed completely for the
 * trust record (trust.ts). The tiers the developer starts use the option as it is.
 */
function editDeveloperDirRefused(dir: string): IosToolError {
  return new IosToolError(
    'xcode',
    `platforms.ios.options.developerDir names ${dir}, which the edit tier doesn't use: SwiftLint loads Xcode's sourcekitd from it, and izzy-ds can't list everything that loads for this repository's trust record, so nothing was run; ` +
      `set DEVELOPER_DIR in the environment to that Xcode's Contents/Developer folder instead (check at the pr and nightly tiers uses the option as it is)`,
  );
}

async function toolUnits(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<CheckUnitResult[]> {
  const files = await iosSourceFiles(ctx);
  const linkUnits = files.links.map((file) => errorUnit(`ios:source:${file}`, `${file} is a symbolic link or lies under one: izzy-ds does not follow links, so it is not checked; check the file at its real place instead`));
  const byUnit = (units: CheckUnitResult[]) => units.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));
  if (files.inScope.length === 0) return linkUnits;
  // the units known before any tool runs (linked and refused sources): a tool that fails costs only its own unit (W08)
  let known = linkUnits;
  try {
    const realRoot = await realpath(ctx.root);
    const inputs = await readySwiftFiles(ctx.root, files.inScope);
    const refusedUnits = [...inputs.refused].map(([file, why]) => errorUnit(`ios:source:${file}`, why));
    // a refused file is context the checker did not have: values defined in it could not be followed, so its verdict
    // on the other files is not proven (review codex-2, W02); their own units stay as judged
    const contextUnit = inputs.refused.size === 0 ? [] : [errorUnit(CHECKER_UNIT, `the checker judged the other files without ${[...inputs.refused.keys()].join(', ')}, which izzy-ds could not read as Swift source, so values defined there could not be followed; fix ${inputs.refused.size === 1 ? 'that file' : 'those files'} (see ${inputs.refused.size === 1 ? 'its unit' : 'their units'}) and run the check again`)];
    known = [...contextUnit, ...byUnit([...refusedUnits, ...linkUnits])];
    const ready = files.inScope.filter((f) => inputs.ready.has(f));
    const context = files.all.filter((f) => !inputs.refused.has(f));
    // at edit the option is refused unless DEVELOPER_DIR is set, as the refusal advises; then DEVELOPER_DIR is used
    if (ctx.tier === 'edit' && ctx.options.developerDir !== undefined && deps.env.DEVELOPER_DIR === undefined) throw editDeveloperDirRefused(ctx.options.developerDir);
    const developerDir = await resolveDeveloperDir(ctx.tier === 'edit' ? { ...ctx.options, developerDir: undefined } : ctx.options, deps);
    const swiftlint = await pinnedSwiftLint(ctx.root, developerDir, deps);
    await resolveChecker(deps);
    const request = await checkerRequest(realRoot, { inScope: ready, all: context }, checkerRegistry(ctx), deps);
    const checked = await runCheckerRequest(request, deps, ctx.root);
    const linted = await lintFiles(ctx, ready, swiftlint, deps, realRoot, inputs.ready);
    // every file that would pass is compared once more with its identity from before the tools, so a file saved after
    // its own chunk (while a later chunk ran) is not passed on contents neither tool judged (review codex-2, W01)
    for (const [file, before] of inputs.ready) {
      if (!linted.unproven.has(file) && !sameIdentity(before, await fileIdentity(ctx.root, file))) linted.unproven.set(file, `${file} ${CHANGED_DURING_CHECK}`);
    }
    const all = [...checked.findings, ...dedupe(checked.findings, linted.findings)];
    const byFile = new Map<string, Finding[]>(files.inScope.map((f) => [f, []]));
    for (const f of all) byFile.get(f.file!)!.push(f);
    const units: CheckUnitResult[] = ready.map((file) => {
      const why = linted.unproven.get(file);
      if (why !== undefined) return errorUnit(`ios:source:${file}`, why);
      const findings = byFile.get(file)!.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.rule.localeCompare(b.rule));
      return { unit: `ios:source:${file}`, scope: 'ios', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings };
    });
    units.push(...refusedUnits, ...linkUnits);
    byUnit(units);
    units.unshift(...contextUnit);
    if (linted.unplaced.length > 0) {
      units.push(errorUnit(SWIFTLINT_PATHS_UNIT, `SwiftLint reported findings izzy-ds can't place on a linted file:\n${linted.unplaced.join('\n')}`));
    }
    return units;
  } catch (err) {
    if (err instanceof IosToolError) return [toolUnit(err), ...known.filter((u) => u.unit !== `ios:source:${err.tool}`)];
    throw err;
  }
}

/**
 * A failure of the machine or the project, not of izzy-ds: an IosToolError, safe-fs refusing a path (UnsafePathError: a
 * link where the gate writes its sync folder), or an error carrying a system code (EACCES).
 */
function operational(err: Error): boolean {
  if (err instanceof IosToolError || err instanceof UnsafePathError) return true;
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code);
}

/** What the stage calls besides the tools, so a test can stand in for it. */
export interface IosSourceSeams {
  catalogGate?: (ctx: AdapterContext<IosOptions>, deps: IosDeps) => Promise<CheckUnitResult[]>;
}

export async function runIosSource(ctx: AdapterContext<IosOptions>, deps: IosDeps, seams: IosSourceSeams = {}): Promise<CheckUnitResult[]> {
  if (deps.os !== 'darwin') {
    return [{
      unit: 'ios:source', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], requires: 'ci-environment',
      detail: `the iOS source stage runs SwiftLint and the Swift checker, which run only on macOS (this host is ${deps.os})`,
    }];
  }
  const units = [...(await iosCopyUnits(ctx)), ...(await toolUnits(ctx, deps))];
  if (ctx.tier === 'edit') return units;
  // a gate that rejects for an operational reason (it reports its refusals as units; a throw is an unexpected failure,
  // such as EACCES reading a catalog) costs only its own unit, never the units collected above (review codex-1, V17).
  // Anything else is a bug and propagates as one (review codex-2, W10).
  let gate: CheckUnitResult[];
  try {
    gate = await (seams.catalogGate ?? runCatalogGate)(ctx, deps);
  } catch (err) {
    if (!(err instanceof Error)) {
      throw new Error(`the String Catalog gate rejected with ${err === null ? 'null' : typeof err}, not an error`, { cause: err });
    }
    if (!operational(err)) throw err;
    gate = [errorUnit(CATALOG_BUILD_UNIT, `the String Catalog gate failed: ${err.message}; fix that and run the check again`)];
  }
  return [...units, ...gate];
}
