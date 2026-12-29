// The iOS source stage (Plan 5 Task 5). In order:
// - what the walks of the source and the translations globs could not look at (issue #121): one `error` unit per folder or
//   name (check/gaps.ts), whatever the rest of the stage does. The links they did not follow (issue #291): one `error` unit
//   per link, `ios:source:link:<path>` (check/links.ts), whatever the tools do;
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
// a developer dir the config names is refused there unless DEVELOPER_DIR is set, because the trust record can't hold what
// SwiftLint loads from it (trust.ts). Compat applies the same policy (toolchain.ts tierDeveloperDir), so `check` gives
// one error, `ios:compat:xcode`, before this stage; the stage on its own gives `ios:source:xcode`.
// Under AdapterContext.noTools (at edit, no compatibility check stands behind the run) no tool is looked for or started: a
// Swift file in scope is one `error` unit.
// Off macOS nothing is spawned: the stage reports itself `not-run`, as runCheck does for a darwin-only adapter.
import { realpath } from 'node:fs/promises';
import { unreadUnits } from '../../../check/gaps.js';
import { withHint } from '../../../check/hints.js';
import { leftOutFiles } from '../../../check/left-out.js';
import { linksInScope, linkUnits } from '../../../check/links.js';
import type { AdapterContext, LeftOutFile } from '../../../core/adapter.js';
import { UnsafePathError } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { CATALOG_BUILD_UNIT, runCatalogGate } from '../catalog/gate.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { cleanResults, ownOf } from '../tool-output.js';
import { IosToolError, resolveChecker, tierDeveloperDir } from '../toolchain.js';
import { checkerRegistry, checkerRequest, runCheckerRequest } from './checker.js';
import { catalogRules, iosCatalogs, iosCopyUnits, type LinkWalk } from './copy.js';
import { iosSourceFiles, swiftRules, type IosSourceFiles } from './files.js';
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

// The links in scope that either walk met, as units: the whole run's, kept to the scope. Which walks met a link is told
// before the scope is, as the unit's words name their keys.
function linksOfRun(ctx: AdapterContext<IosOptions>, source: LinkWalk, copy: LinkWalk): CheckUnitResult[] {
  const met = new Set([source, copy].flatMap((w) => linksInScope(ctx.root, w.links, ctx.scope, w.takes, ctx.rejected)).map((l) => l.path));
  const kept = (w: LinkWalk) => w.links.filter((l) => met.has(l.path));
  return linkUnits('ios', kept(source), kept(copy));
}

/** The changed files neither walk takes, and why (Adapter.sourceLeavesOut). */
export const iosLeftOut = async (ctx: AdapterContext<IosOptions>): Promise<LeftOutFile[]> => leftOutFiles(ctx, [swiftRules(ctx), catalogRules(ctx)]);

/** What the stage says of the links in scope: Adapter.sourceLinkUnits. */
export async function iosLinkUnits(ctx: AdapterContext<IosOptions>): Promise<CheckUnitResult[]> {
  return linksOfRun(ctx, await iosSourceFiles(ctx), await iosCatalogs(ctx));
}

/** The units of the files in scope, and `links`, those of the links, which stand whatever the tools do. */
async function toolUnits(ctx: AdapterContext<IosOptions>, deps: IosDeps, files: IosSourceFiles, links: CheckUnitResult[]): Promise<CheckUnitResult[]> {
  const byUnit = (units: CheckUnitResult[]) => units.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));
  if (files.inScope.length === 0) return links;
  if (ctx.noTools) {
    // the check holds back every Swift file it knows of, so one here came to light after it asked (a file made meanwhile)
    const why = withHint('SwiftLint and the Swift checker did not check this file: the tools were not compared with compat.json for it', 'run the check again');
    return byUnit([...links, ...files.inScope.map((file) => errorUnit(`ios:source:${file}`, why))]);
  }
  // the units known before any tool runs (linked and refused sources): a tool that fails costs only its own unit (W08)
  let known = links;
  try {
    const realRoot = await realpath(ctx.root);
    const inputs = await readySwiftFiles(ctx.root, files.inScope);
    const refusedUnits = [...inputs.refused].map(([file, why]) => errorUnit(`ios:source:${file}`, why));
    // a refused file is context the checker did not have: values defined in it could not be followed, so its verdict
    // on the other files is not proven (review codex-2, W02); their own units stay as judged
    const contextUnit = inputs.refused.size === 0 ? [] : [errorUnit(CHECKER_UNIT, `the checker judged the other files without ${[...inputs.refused.keys()].join(', ')}, which izzy-ds could not read as Swift source, so values defined there could not be followed; fix ${inputs.refused.size === 1 ? 'that file' : 'those files'} (see ${inputs.refused.size === 1 ? 'its unit' : 'their units'}) and run the check again`)];
    known = [...contextUnit, ...byUnit([...refusedUnits, ...links])];
    const ready = files.inScope.filter((f) => inputs.ready.has(f));
    const context = files.all.filter((f) => !inputs.refused.has(f));
    // the tier's developer dir: at edit the option is refused unless DEVELOPER_DIR is set, as the refusal advises (R03)
    const developerDir = await tierDeveloperDir(ctx.options, deps, ctx.tier);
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
    units.push(...refusedUnits, ...links);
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
  // every text a unit of this stage holds goes into the report, which the CI job uploads
  const own = ownOf([await realpath(ctx.root).catch(() => ctx.root), ctx.root], deps.env);
  const copy = await iosCopyUnits(ctx);
  const files = await iosSourceFiles(ctx);
  const units = [...unreadUnits('ios', files.gaps, copy.gaps), ...copy.units, ...(await toolUnits(ctx, deps, files, linksOfRun(ctx, files, copy)))];
  if (ctx.tier === 'edit') return cleanResults(units, own);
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
  return cleanResults([...units, ...gate], own);
}
