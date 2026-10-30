// The check report (spec §7.1): every unit, every finding with its baseline id, the evaluation, and the coverage
// that says what actually ran. `CheckReport` is also the JSON shape: `check --json` prints it and LAST_REPORT_PATH
// (Task 10) stores it, field for field.
import type { CheckScope } from '../core/seams.js';
import type { CheckUnitResult, Evaluation, Platform, Stage, Tier } from '../core/types.js';
import type { FingerprintedFinding } from './baseline.js';
import { PLATFORM_ORDER } from './prepare.js';
import { parseRenderedUnitId } from './units.js';

export interface PlatformCoverage {
  sourceUnits: number;
  states: string[]; // 'Component/state' rendered (fresh or cached)
  configs: string[]; // distinct configKey values (Task 4 parseRenderedUnitId)
  other: string[]; // rendered unit ids that are not component units (e.g. routes)
  cached: string[]; // components served from the cache
  notRun: string[]; // not-run unit ids
}
export interface Coverage {
  stages: Stage[];
  affected: 'all' | Partial<Record<Platform, string[]>>;
  platforms: Partial<Record<Platform, PlatformCoverage>>;
}
export interface CheckReport {
  version: 1;
  tier: Tier;
  stages: Stage[];
  scope: CheckScope;
  results: CheckUnitResult[]; // after reasoned suppressions are moved out; every finding in them is a FingerprintedFinding
  findings: FingerprintedFinding[]; // every failing finding
  suppressions: FingerprintedFinding[]; // reasoned inline suppressions (reported, never failing)
  evaluation: Evaluation;
  coverage: Coverage;
  complete: string[]; // '<scope>:<stage>' pairs that ran fully; pruning uses them
  // The platforms whose platform-wide rendered work ran: every rendered unit there that isn't a spec'd component's own
  // or a coverage unit (routes, aggregate checks such as a Storybook a11y run, spec-less gallery entries) passed or
  // failed. A rendered baseline entry is pruned only on these (Task 12): a component unit beside a platform-wide gap
  // proves nothing fixed.
  renderedComplete: Platform[];
  // Sorted, unique ids of the findings evaluation dropped, because their unit became an error under the path rule
  // (a file that isn't repo-relative POSIX) or the shared-id rule. Each one existed, so --update-baseline counts it as
  // seen: seen = ids of `findings` ∪ `withheld` (Task 12), and an entry whose finding was found is never pruned.
  withheld: string[];
}

// Code-unit order, so the report never depends on the host's locale.
const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

// A unit counts as coverage only when it ran to a verdict: an error or a not-run unit checked nothing.
const ran = (r: CheckUnitResult): boolean => r.outcome === 'pass' || r.outcome === 'fail';

/**
 * Coverage per platform that has a unit (or cached components) in `results`. Source units, states, configurations and
 * other rendered units count only units that passed or failed; `notRun` lists every not-run unit of the platform.
 * `rendered` comes from the rendered stage (Task 11); without it, `affected` is 'all' and nothing is cached.
 */
export function buildCoverage(
  results: CheckUnitResult[],
  stages: Stage[],
  rendered?: { affected: Coverage['affected']; cached: Partial<Record<Platform, string[]>> },
): Coverage {
  const platforms: Partial<Record<Platform, PlatformCoverage>> = {};
  for (const p of PLATFORM_ORDER) {
    const mine = results.filter((r) => r.scope === p);
    const cached = rendered?.cached[p] ?? [];
    if (mine.length === 0 && cached.length === 0) continue;
    const states: string[] = [];
    const configs: string[] = [];
    const other: string[] = [];
    for (const r of mine) {
      if (r.stage !== 'rendered' || !ran(r)) continue;
      const parsed = parseRenderedUnitId(r.unit);
      if (parsed && parsed.platform === p) {
        states.push(`${parsed.component}/${parsed.state}`);
        configs.push(parsed.configKey);
      } else other.push(r.unit);
    }
    platforms[p] = {
      sourceUnits: mine.filter((r) => r.stage === 'source' && ran(r)).length,
      states: sorted(states),
      configs: sorted(configs),
      other: sorted(other),
      cached: sorted(cached),
      notRun: sorted(mine.filter((r) => r.outcome === 'not-run').map((r) => r.unit)),
    };
  }
  return { stages: [...stages], affected: rendered?.affected ?? 'all', platforms };
}
