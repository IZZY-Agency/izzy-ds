// The run plan TS writes and the report the kit's XCUITest runner writes (Plan 5 Task 8). Both are fixed by the Swift
// side as built: native/ios/IzzyDSTestKit/Sources/IzzyDSUITestKit/{RunPlan,RunReport}.swift and the shared fixtures
// Tests/IzzyDSTestKitTests/Fixtures/{run-plan.json,run-report.json}.
import { z, type ZodType } from 'zod';

export interface SnapshotSettings { directory: string; compare: boolean; record: 'never' | 'missing' | 'all'; precision: number; perceptualPrecision: number }
export interface RunUnit { id: string; component: string; state: string; configKey: string; launchArguments: string[]; expectedCanvas: string; minTarget: number }
export interface RunPlan { version: 1; bundleId: string; reportPath: string; snapshot: SnapshotSettings; units: RunUnit[] }

export interface Issue {
  rule: string; message: string; element: string;
  // Of an audit's issue: the element's own accessibility identifier ('' when it has none) and how many elements of the
  // trees read before and after that audit call have it, 0 when they do not show the element itself. Absent on every other
  // issue, and from a kit copy installed before the two were added.
  identifier?: string | undefined;
  identifierCount?: number | undefined;
  // In the same trees, the elements without an identifier that are printed as this one's (`button:Open`). Absent from an
  // older copy, whose count was of the tree after the audit alone.
  lookalikeCount?: number | undefined;
  // The element's number among all the elements of the screen printed by the same name, failing or not: 1 for the first,
  // 0 when the kit could not tell. Absent from a snapshot's issue, and from an older copy.
  elementNumber?: number | undefined;
  // Of an audit's issue, when the app's tree could not be read before or after that audit call. Absent otherwise.
  treeUnread?: true | undefined;
}
export interface UnitReport {
  id: string;
  status: 'ran' | 'error';
  detail?: string;
  audits: string[]; // the audit types judged in full; [] when the unit stopped before or during the audit
  issues: Issue[];
  snapshot: 'compared' | 'recorded' | 'skipped';
  launches: number; // of this unit: 1, up to 5 when iOS draws the state a hair apart from launch to launch; 0 = never launched
  notes: string[]; // said in the component unit's detail: each text field whose target was judged through its marked container
}
export interface RunReport { version: 1; units: UnitReport[] }

/**
 * Written into every plan. No pixel may count as different, and a pixel counts when its colour is more than
 * (1 - 0.98) * 100 = 2 deltaE away (Core Image's CILabDeltaE on the encoded values; swift-snapshot-testing 1.19.7,
 * UIImage.swift, perceptuallyCompare). A smaller change of colour matches, on every launch alike.
 */
export const SNAPSHOT_PRECISION = 1;
export const SNAPSHOT_PERCEPTUAL_PRECISION = 0.98;

export const runPlanSchema: ZodType<RunPlan> = z.strictObject({
  version: z.literal(1),
  bundleId: z.string(),
  reportPath: z.string(),
  snapshot: z.strictObject({
    directory: z.string(), compare: z.boolean(), record: z.enum(['never', 'missing', 'all']), precision: z.number(), perceptualPrecision: z.number(),
  }),
  units: z.array(z.strictObject({
    id: z.string(), component: z.string(), state: z.string(), configKey: z.string(), launchArguments: z.array(z.string()), expectedCanvas: z.string(), minTarget: z.number(),
  })),
});

/**
 * Why the fields that prove which element an issue is on can't all be true, or undefined. They are read as a set (review 1
 * of #219): each can be of its type in a report where together they would let an exception cover another element. What a
 * kit copy writes: all four for an audit's issue (AuditRecorder.swift), of which one older than #208 has the first two and
 * one older than #206 none; a number alone for any other issue, none in an older copy; nothing for a snapshot's.
 */
function proofProblem({ rule, element, identifier, identifierCount: count, lookalikeCount: lookalikes, elementNumber: number, treeUnread }: Issue): string | undefined {
  const given = [identifier, count, lookalikes, number].filter((v) => v !== undefined).length;
  if (treeUnread === true && given !== 4) return 'only an audit\'s issue, with all of its proof, says that a tree could not be read';
  if (given === 0) return undefined;
  if (rule.startsWith('ios/snapshot-')) return 'a snapshot has none';
  if (!rule.startsWith('ios/a11y-')) return given === 1 && number !== undefined && number > 0 ? undefined : 'only an audit\'s issue has more than an elementNumber, from 1 on';
  if (identifier === undefined || count === undefined || given === 3) return 'an audit\'s issue has identifier, identifierCount, lookalikeCount and elementNumber';
  if (identifier === '') {
    if (count !== 0 || (lookalikes ?? 0) !== 0) return 'nothing is counted for an element without an identifier';
    if (element === '') return (number ?? 0) === 0 ? undefined : 'an element that could not be read has no number';
    return /^[A-Za-z0-9-]+:/.test(element) ? undefined : 'an element without an identifier is named by its type and label';
  }
  if (element !== identifier) return 'an element with an identifier is named by it';
  if (lookalikes === undefined) return undefined;
  // no tree holds two elements printed as it (a count of 0 can stand for one, AuditRecorder.swift), so none is a second one
  if (Math.max(count, 1) + lookalikes === 1 && number! > 1) return 'the only element of its name is number 1';
  if (count !== 1) return undefined;
  if (treeUnread === true) return 'an identifier is not proven by a tree that could not be read';
  // both trees show it, so it has a number; and nothing else prints as it unless a look-alike does
  return lookalikes === 0 ? (number === 1 ? undefined : 'the only element of its name is number 1') : number! > 0 ? undefined : 'an element that both trees show has a number';
}

export const runReportSchema: ZodType<RunReport> = z.strictObject({
  version: z.literal(1),
  units: z.array(z.strictObject({
    id: z.string(),
    status: z.enum(['ran', 'error']),
    detail: z.string().optional(),
    audits: z.array(z.string()),
    issues: z.array(z.strictObject({
      rule: z.string(), message: z.string(), element: z.string(), identifier: z.string().optional(), identifierCount: z.number().int().min(0).optional(),
      lookalikeCount: z.number().int().min(0).optional(), elementNumber: z.number().int().min(0).optional(), treeUnread: z.literal(true).optional(),
    }).superRefine((i, ctx) => {
      const problem = proofProblem(i);
      if (problem !== undefined) ctx.addIssue({ code: 'custom', message: `what it says of its element is contradictory: ${problem}` });
    })),
    snapshot: z.enum(['compared', 'recorded', 'skipped']),
    // Absent from a kit copy installed before the two were added, which nothing stops from running: it launched a unit once.
    launches: z.number().int().min(0).default(1),
    notes: z.array(z.string()).default([]),
  })),
});

/** The plan's bytes: two-space JSON with keys in the Swift structs' field order (not sorted), and one newline. */
export function encodeRunPlan(p: RunPlan): string {
  const s = p.snapshot;
  const ordered = {
    version: p.version,
    bundleId: p.bundleId,
    reportPath: p.reportPath,
    snapshot: { directory: s.directory, compare: s.compare, record: s.record, precision: s.precision, perceptualPrecision: s.perceptualPrecision },
    units: p.units.map((u) => ({
      id: u.id, component: u.component, state: u.state, configKey: u.configKey, launchArguments: u.launchArguments, expectedCanvas: u.expectedCanvas, minTarget: u.minTarget,
    })),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
