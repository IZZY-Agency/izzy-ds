// Codex review of PR #21, finding A2-15: the refusal apply gives without a terminal said a plan "would replace edited
// text" when the marked step was a first CODEOWNERS block that changes who approves implementation paths. It must give
// the step's own reason, the note the planner recorded for it, and keep the edited-text reason for a block that does
// replace edited text. The plans here are test inputs.
import { describe, expect, it } from 'vitest';
import { confirmationFor } from '../../src/lifecycle/plan/finalize.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';

const OWNERS_NOTE = '.github/CODEOWNERS: the izzy-ds block changes who approves implementation paths, so apply asks first: adds src/button.tsx @octo-org/design-system';
const plan = (steps: ApplyStep[], notes: string[]): Plan => ({
  version: 1,
  command: 'sync',
  phase: 'sync',
  kitVersion: '0.1.0',
  createdAt: '2026-11-27T10:00:00.000Z',
  packageManager: null,
  packageDir: '.',
  steps,
  conflicts: [],
  hooks: [],
  notes,
  next: [],
  base: {},
  digest: 'sha256:' + '0'.repeat(64),
});
const owners: ApplyStep = { kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds:codeowners', block: 'src/button.tsx @octo-org/design-system\n', confirm: 'needs-confirmation' };
const agents: ApplyStep = { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'kit text (test input)\n', confirm: 'needs-confirmation' };
const refusal = (p: Plan) => {
  const c = confirmationFor(p, (s) => s.kind === 'managed-block' && s.confirm === 'needs-confirmation', { isTTY: false, yes: false, cli: 'npx izzy-ds@0.1.0' });
  expect(c.kind).toBe('refuse');
  return (c as Extract<typeof c, { kind: 'refuse' }>).message;
};

describe("apply's refusal without a terminal names each step's own reason (A2-15)", () => {
  it('a CODEOWNERS block that changes who approves', () => {
    const message = refusal(plan([owners], [OWNERS_NOTE]));
    expect(message).toContain(OWNERS_NOTE);
    expect(message).not.toContain('edited text');
    expect(message).toContain('npx izzy-ds@0.1.0 apply --yes');
  });
  it('a block that replaces edited text keeps that reason, beside the CODEOWNERS one', () => {
    const message = refusal(plan([owners, agents], [OWNERS_NOTE]));
    expect(message).toContain(OWNERS_NOTE);
    expect(message).toContain('AGENTS.md: it would replace edited text');
  });
});
