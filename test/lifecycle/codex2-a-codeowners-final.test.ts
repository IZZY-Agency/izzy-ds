// Codex re-check of PR #21, R3-6: codeownersSteps measures the CODEOWNERS it projects, but finalizePlan reads the host
// again, so a team edit in between that grows it past GitHub's 3,000,000-byte limit was planned over. finalizePlan now
// measures the exact text each step leaves at a CODEOWNERS host. Every owner, config and file text here is a test input.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { CODEOWNERS_MAX_BYTES, codeownersSteps } from '../../src/lifecycle/codeowners.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const OWNER = '@octo-org/design-system';
const WEB = { web: { level: 'strict', source: ['src/**/*.tsx'] } };
const consumerConfig = () =>
  testConfig({ role: 'consumer', outputs: [], platforms: WEB, home: { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) } });

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

// a valid team CODEOWNERS of exactly `bytes` bytes: comment lines, then one rule
function teamFile(bytes: number): string {
  const rule = '* @octo-org/everyone\n';
  const line = `# ${'x'.repeat(97)}\n`;
  let text = line.repeat(Math.floor((bytes - rule.length) / line.length));
  text += '#'.repeat(bytes - rule.length - text.length - 1) + '\n';
  return text + rule;
}

describe('finalizePlan measures the CODEOWNERS it plans (R3-6)', () => {
  it('a team edit that grows the host after codeownersSteps gives a conflict, not the step', async () => {
    const config = consumerConfig();
    const root = await makeRepo({ '.github/CODEOWNERS': teamFile(1000), [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    roots.push(root);
    const out = await codeownersSteps(root, config, [], [OWNER]);
    expect(out.steps).toHaveLength(1);
    await writeFile(path.join(root, '.github/CODEOWNERS'), teamFile(CODEOWNERS_MAX_BYTES - 10)); // the team edit, in between
    const plan = await finalizePlan(root, { command: 'sync', phase: 'test', createdAt: '2026-11-27', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([
      { path: '.github/CODEOWNERS', reason: expect.stringMatching(/^would be \d+ bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then run the command again$/) },
    ]);
  });

  it('a host that stays under the limit keeps its step', async () => {
    const config = consumerConfig();
    const root = await makeRepo({ '.github/CODEOWNERS': teamFile(1000), [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    roots.push(root);
    const out = await codeownersSteps(root, config, [], [OWNER]);
    await writeFile(path.join(root, '.github/CODEOWNERS'), teamFile(2000));
    const plan = await finalizePlan(root, { command: 'sync', phase: 'test', createdAt: '2026-11-27', steps: out.steps, kitBlocks: out.kitBlocks });
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps).toHaveLength(1);
  });

  it('an integrate step that would grow a CODEOWNERS host past the limit is a conflict too', async () => {
    const config = consumerConfig();
    const before = teamFile(1000);
    const root = await makeRepo({ CODEOWNERS: before, [CONFIG_PATH]: JSON.stringify(config, null, 2) + '\n' });
    roots.push(root);
    const after = teamFile(CODEOWNERS_MAX_BYTES + 10);
    const plan = await finalizePlan(root, { command: 'init', phase: 'test', createdAt: '2026-11-27', steps: [{ kind: 'integrate', path: 'CODEOWNERS', before, after, description: 'test input' }] });
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts.map((c) => c.path)).toEqual(['CODEOWNERS']);
  });
});
