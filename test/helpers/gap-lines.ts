import type { InstallGap, PlanStep } from '../../src/core/seams.js';
import type { Platform } from '../../src/core/types.js';
import { planGapNotes } from '../../src/lifecycle/detect.js';

/** What a plan's notes say of the folders an installer could not look in, as setup and update word its steps. */
export const gapLines = (steps: readonly PlanStep[]): string[] =>
  planGapNotes([], new Map(steps.flatMap((s): [Platform, InstallGap[]][] => (s.kind === 'set-platform-config' ? [[s.platform, s.unread ?? []]] : [])))).map((n) => n.line);
