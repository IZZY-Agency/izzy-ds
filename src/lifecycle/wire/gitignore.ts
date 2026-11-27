// The .gitignore block (Plan 3 Task 4): the files izzy-ds writes while it works, which never belong in a commit.
import type { ApplyStep } from '../plan/types.js';

/** Task 2's REGENERATED_KIT_BLOCKS entry `{ path: '.gitignore', marker: 'izzy-ds-state' }`. */
export const STATE_IGNORE_MARKER = 'izzy-ds-state';

// One path per line. `.izzy-ds/.izzy-tmp-*` is what a stopped izzy-ds run leaves behind (Task 3, round 9);
// `.izzy-ds/apply.lock*` is the checkout claim and its siblings (Codex review A1-2), held while an apply runs; Plan 2
// requires the cache to be ignored, and the `**/` form also covers a cache under a packageDir or a nested kit folder.
const LINES = ['.izzy-ds/plan.json', '.izzy-ds/plan.diff', '.izzy-ds/staging/', '.izzy-ds/.izzy-tmp-*', '.izzy-ds/apply.lock*', '**/.izzy-ds/cache/'];

/** The block's fixed text: every planner passes it as `kitBlocks['.gitignore#izzy-ds-state']`. */
export function gitignoreBlock(): string {
  return LINES.join('\n');
}

export function gitignoreStep(): Extract<ApplyStep, { kind: 'managed-block' }> {
  return { kind: 'managed-block', path: '.gitignore', marker: STATE_IGNORE_MARKER, block: gitignoreBlock() };
}
