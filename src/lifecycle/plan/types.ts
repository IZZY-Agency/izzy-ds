import type { PackageManager, PlanStep } from '../../core/seams.js';

export type LifecycleCommand = 'init' | 'adopt' | 'sync' | 'update' | 'migrate' | 'remove';
export type AgentId = 'claude-code' | 'codex' | 'cursor';
export type Reversal =
  | { kind: 'json-unset'; pointer: string[]; value: unknown } // remove the key at pointer if it still deep-equals value
  // remove the hook entries isIzzyHookEntry matches; `created`: the JSON pointers of the containers the merge added
  // (['hooks'], ['hooks', '<event>']), the only emptied ones the strip removes. Absent (an older journal): every one
  | { kind: 'json-hook-strip'; marker: string; created?: string[][] };
export type ApplyStep =
  | (PlanStep & { reverse?: Reversal })
  | { kind: 'delete'; path: string; digest: string; description: string };
export interface Conflict {
  path: string;
  reason: string;
}
export interface HookListing {
  agent: AgentId;
  owner: 'izzy-ds' | 'impeccable';
  file: string;
  event: string;
  matcher: string | null;
  command: string;
  timeout: number;
}
export interface Plan {
  version: 1;
  command: LifecycleCommand;
  phase: string;
  kitVersion: string;
  createdAt: string;
  packageManager: PackageManager | null;
  packageDir: string;
  steps: ApplyStep[];
  conflicts: Conflict[];
  hooks: HookListing[];
  notes: string[];
  next: string[];
  base: Record<string, string | null>; // path -> sha256 at plan time; null = absent
  digest: string; // sha256 of prettyJson(plan without digest)
}
export type PlanDraft = Pick<Plan, 'command' | 'phase' | 'createdAt'> &
  Partial<Pick<Plan, 'packageManager' | 'packageDir' | 'steps' | 'conflicts' | 'hooks' | 'notes' | 'next'>>;

export class PlanError extends Error {
  readonly code: 'missing' | 'invalid' | 'tampered' | 'stale' | 'pending';
  constructor(code: PlanError['code'], message: string) {
    super(message);
    this.name = 'PlanError';
    this.code = code;
  }
}

export const PLAN_PATH = '.izzy-ds/plan.json';
export const PLAN_DIFF_PATH = '.izzy-ds/plan.diff';
