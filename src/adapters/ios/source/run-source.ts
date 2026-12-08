// The iOS source stage (Plan 5 Task 5). In order:
// - the copy units over the String Catalogs (copy.ts), at every tier;
// - the tools: the developer dir, the pinned SwiftLint and the verified checker. One that can't be had is one `error`
//   unit `ios:source:<tool>` (`xcode`, `swiftlint`, `checker`) whose detail says what to do, and no per-file unit, so
//   nothing passes without having been checked. The same holds for a tool that fails while it runs;
// - the checker over the in-scope files (the whole source set as context), then SwiftLint over the same files. A
//   SwiftLint finding on a line the checker reports is dropped: the checker is the authority (spec §7.3);
// - one unit per in-scope file, `ios:source:<file>`: `error` when this run can't prove both tools judged the file as it
//   is (inputs.ts: unreadable, not UTF-8, changed or gone during the check; or its SwiftLint chunk reported another
//   file), else `fail` with its findings, else `pass`. Suppression findings stay
//   in their unit; Plan 2 moves the reasoned ones out.
// - at `pr` and `nightly`, the String Catalog gate's units (catalog/gate.ts), once per run, whatever the tools above
//   gave: the gate reports its own refusals (no macOS, no Xcode, packages not resolved) as units in its own words.
// At `edit` nothing else runs, and only SwiftLint and the checker are spawned (never xcode-select, xcodebuild or xcrun).
// Off macOS nothing is spawned: the stage reports itself `not-run`, as runCheck does for a darwin-only adapter.
import { realpath } from 'node:fs/promises';
import type { AdapterContext } from '../../../core/adapter.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { runCatalogGate } from '../catalog/gate.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { IosToolError, resolveChecker, resolveDeveloperDir } from '../toolchain.js';
import { checkerRegistry, checkerRequest, runCheckerRequest } from './checker.js';
import { iosCopyUnits } from './copy.js';
import { iosSourceFiles } from './files.js';
import { readySwiftFiles } from './inputs.js';
import { lintFiles, pinnedSwiftLint } from './swiftlint.js';

export const SWIFTLINT_PATHS_UNIT = 'ios:source:swiftlint:paths';

const errorUnit = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail });
const toolUnit = (err: IosToolError) => errorUnit(`ios:source:${err.tool}`, err.message);

/** The SwiftLint findings that remain once the checker's own findings are in: none on a line the checker reports. */
export function dedupe(checker: Finding[], swiftlint: Finding[]): Finding[] {
  const lines = new Set(checker.map((f) => `${f.file}\u0000${f.line}`));
  return swiftlint.filter((f) => !lines.has(`${f.file}\u0000${f.line}`));
}

async function toolUnits(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<CheckUnitResult[]> {
  const files = await iosSourceFiles(ctx);
  if (files.inScope.length === 0) return [];
  try {
    const realRoot = await realpath(ctx.root);
    const inputs = await readySwiftFiles(ctx.root, files.inScope);
    const ready = files.inScope.filter((f) => inputs.ready.has(f));
    const context = files.all.filter((f) => !inputs.refused.has(f));
    const developerDir = await resolveDeveloperDir(ctx.options, deps);
    const swiftlint = await pinnedSwiftLint(ctx.root, developerDir, deps);
    await resolveChecker(deps);
    const request = await checkerRequest(realRoot, { inScope: ready, all: context }, checkerRegistry(ctx), deps);
    const checked = await runCheckerRequest(request, deps, ctx.root);
    const linted = await lintFiles(ctx, ready, swiftlint, deps, realRoot, inputs.ready);
    const all = [...checked.findings, ...dedupe(checked.findings, linted.findings)];
    const byFile = new Map<string, Finding[]>(files.inScope.map((f) => [f, []]));
    for (const f of all) byFile.get(f.file!)!.push(f);
    const units: CheckUnitResult[] = files.inScope.map((file) => {
      const why = inputs.refused.get(file) ?? linted.unproven.get(file);
      if (why !== undefined) return errorUnit(`ios:source:${file}`, why);
      const findings = byFile.get(file)!.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.rule.localeCompare(b.rule));
      return { unit: `ios:source:${file}`, scope: 'ios', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings };
    });
    if (linted.unplaced.length > 0) {
      units.push(errorUnit(SWIFTLINT_PATHS_UNIT, `SwiftLint reported findings izzy-ds can't place on a linted file:\n${linted.unplaced.join('\n')}`));
    }
    return units;
  } catch (err) {
    if (err instanceof IosToolError) return [toolUnit(err)];
    throw err;
  }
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
  return [...units, ...(await (seams.catalogGate ?? runCatalogGate)(ctx, deps))];
}
