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

export const runReportSchema: ZodType<RunReport> = z.strictObject({
  version: z.literal(1),
  units: z.array(z.strictObject({
    id: z.string(),
    status: z.enum(['ran', 'error']),
    detail: z.string().optional(),
    audits: z.array(z.string()),
    issues: z.array(z.strictObject({
      rule: z.string(), message: z.string(), element: z.string(), identifier: z.string().optional(), identifierCount: z.number().int().min(0).optional(),
      lookalikeCount: z.number().int().min(0).optional(), elementNumber: z.number().int().min(0).optional(),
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
