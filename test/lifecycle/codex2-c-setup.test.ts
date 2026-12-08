// Codex re-check, round 2, group c: the setup plan's build preview (R3-8, R4-5, R4-6). The token fixture is the labelled
// basic fixture (test/fixtures/tokens/basic); every other file, owner and value below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { clusterValues, PROPOSAL_PATH, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { CODEOWNERS_MARKER, OWNERS_PATH } from '../../src/lifecycle/codeowners.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000;
// a symlink needs a privilege a Windows runner may not grant; the check is the same code on every OS
const WIN = process.platform === 'win32';
const OWNER = '@octo-org/design-system';
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = await copyFixture('basic');
  write(root, 'package.json', PKG);
  write(root, 'package-lock.json', LOCK);
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-11-27T00:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  ...over,
});
const web = () => lifecycleStub('web', { detect: true, installSteps: () => [] });
const buildStep = (plan: Plan) => plan.steps.find((s): s is Extract<Plan['steps'][number], { kind: 'run' }> => s.kind === 'run' && s.command.includes('build'));

// an approved proposal with no web aliases (test input)
function approvedProposal(): Proposal {
  const m = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });
  const p = clusterValues([m('color', '#101219', '--color-ink'), m('color', '#ffffff', '--color-card'), m('color', '#f5c542', '--color-amber'), m('dimension', '6px', '--izzy-radius-control')]);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  p.appearances = { light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card', 'color.action.primary': 'palette.amber' } };
  return p;
}
// a built home whose token source is then replaced by an approved proposal: the resolver gone, the registry and the
// marked tokens-dist/css/aliases.css kept
async function proposalHome(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const r = await home();
  await runBuild(r.root, await loadConfig(r.root), generators);
  expect(fs.existsSync(path.join(r.root, 'tokens-dist/css/aliases.css'))).toBe(true);
  fs.rmSync(path.join(r.root, 'tokens'), { recursive: true });
  write(r.root, PROPOSAL_PATH, JSON.stringify(approvedProposal(), null, 2) + '\n');
  return r;
}

beforeEach(() => isolateGit());

describe('R3-8: the preview checks every destination as the build does', { timeout: SLOW }, () => {
  it.skipIf(WIN)('a root CODEOWNERS that is a symlink to a file in the checkout is a planning conflict', async () => {
    const r = await home();
    write(r.root, 'owners/team.txt', '* @octo-org/everyone\n');
    fs.symlinkSync('owners/team.txt', path.join(r.root, 'CODEOWNERS'));
    const plan = await planSetup(r.root, opts({ owners: [OWNER] }), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toContainEqual({
      path: 'CODEOWNERS',
      reason: `"CODEOWNERS" can't be written: it is a symlink, and izzy-ds build never goes through one (the setup plan's build step would fail)`,
    });
    expect(buildStep(plan)?.description ?? '').not.toContain('CODEOWNERS');
  });

  it.skipIf(WIN)('a symlinked folder on the way to a generated output is a planning conflict too', async () => {
    const r = await home();
    await runBuild(r.root, await loadConfig(r.root), generators);
    fs.renameSync(path.join(r.root, 'tokens-dist/css'), path.join(r.root, 'css-real'));
    fs.symlinkSync('../css-real', path.join(r.root, 'tokens-dist/css'));
    const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
    expect(plan.conflicts.some((c) => c.path.startsWith('tokens-dist/css/') && /"tokens-dist\/css" is a symlink/.test(c.reason))).toBe(true);
  });
});

describe('R4-6: with no --owners the preview uses the owners file already there', { timeout: SLOW }, () => {
  it('an approved proposal, no resolver, an owners file and an edited kit block: a planning conflict', async () => {
    const r = await proposalHome();
    write(r.root, OWNERS_PATH, `${OWNER}\n`);
    write(r.root, '.github/CODEOWNERS', upsertBlock('* @octo-org/everyone\n', '.github/CODEOWNERS', CODEOWNERS_MARKER, '/src/ @octo-org/intruder\n'));
    const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toContainEqual({
      path: '.github/CODEOWNERS',
      reason: ".github/CODEOWNERS: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again (the setup plan's build step would fail)",
    });
  });
});

describe('R4-5: a proposal-backed first build names every file it may delete', { timeout: SLOW }, () => {
  it('names the marked aliases.css, and what the build then deletes is among the files named', async () => {
    const r = await proposalHome();
    const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toEqual([]);
    const description = buildStep(plan)?.description ?? '';
    const m = /; it deletes each of (.+) that the new token source no longer generates$/.exec(description);
    expect(m).not.toBeNull();
    const named = m![1]!.split(', ');
    expect(named).toContain('tokens-dist/css/aliases.css');
    // the apply's file steps, then its build step: every planned create is written, then the build runs
    for (const s of plan.steps) if (s.kind === 'create' && !fs.existsSync(path.join(r.root, s.path))) write(r.root, s.path, s.contents);
    // and the developer drops the aliases before the build runs (a source edit between planning and the build): the
    // build deletes aliases.css, which the plan named as one it may delete
    fs.rmSync(path.join(r.root, 'tokens/aliases.json'));
    const built = await runBuild(r.root, await loadConfig(r.root), generators);
    expect(built.removed).toContain('tokens-dist/css/aliases.css');
    for (const p of built.removed) expect(named).toContain(p);
    // cross item c/1: the run step itself carries the named set, which the build the apply runs is held to
    expect(buildStep(plan)?.command.slice(0, 3)).toEqual(['izzy-ds', 'build', `--only-delete=${named.join(',')}`]);
    // and every destination outside tokens-dist/ it writes (Codex re-check 4 T3-6, T4-2)
    expect(buildStep(plan)?.command[3]).toMatch(/^--only-write=/);
  });
});
