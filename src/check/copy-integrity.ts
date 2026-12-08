// Copy integrity in every selection (review codex-2 H05). The DESIGN.md and sidecar copies impeccable's lookup reads
// are vouched for only when this run verified them: a consumer's copies of the home's (lifecycle/home/artifact.ts
// designCopyJudgement) and a home's package mirror (build/freshness.ts mirrorJudgement). A whole check reports a bad
// one through its freshness stage (core:freshness:home-artifact, core:freshness:<mirror>). A selection that leaves the
// freshness stage out (`--stage source`, `--tier edit` whatever its file filter, `--stage spec`, ...) gets the units
// here instead, whatever the web stage's targets: the web stage only consumes the verdicts, so it neither runs
// impeccable on an unverified copy's word nor reports it a second time. The units are the ones the web stage and
// freshness gave before: `web:source:design-md:<copy>` for a consumer's, `core:freshness:<mirror>` for a home's.
// Nothing runs where web isn't in the selection: no web stage reads a copy there.
import type { Config } from '../core/config.js';
import type { Platform, CheckUnitResult } from '../core/types.js';
import { mirrorJudgement } from '../build/freshness.js';
import { designCopyJudgement } from '../lifecycle/home/artifact.js';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The copy-integrity units of a run whose selection leaves the freshness stage out (`selection`: its platforms). */
export async function copyIntegrityUnits(root: string, config: Config, selection: readonly Platform[], run: object): Promise<CheckUnitResult[]> {
  if (!selection.includes('web') || config.platforms.web === undefined) return [];
  try {
    if (config.role === 'consumer') return (await designCopyJudgement(root, config, run, true)).units;
    return (await mirrorJudgement(root, config, run, true)).units;
  } catch (err) {
    return [{ unit: 'web:source:design-md-copy', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: `can't verify the copies of the home's DESIGN.md: ${messageOf(err)}` }];
  }
}
