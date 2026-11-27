// Codex re-check 3, group c: the setup plan's first build (S3-4, S4-2, S4-11, S4-12). Invariant (S3-4/S4-2): the build an
// approved setup plan runs replaces a file in dist/ only when izzy-ds can tell it made it (madeByKit: the on-disk registry
// lists it, it is that registry, a parseable home artifact, or bytes the build leaves as they are), since the plan holds
// no copy of it; planning asks the same, over every file in dist/ when the token source is only proposed, and runBuild
// asks again before its first write. The token fixture is the labelled basic fixture (test/fixtures/tokens/basic); every
// other file, owner and value below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { BuildError, generateAll, runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { clusterValues, PROPOSAL_PATH, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { OWNERS_PATH } from '../../src/lifecycle/codeowners.js';
import { PlanError, type Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000;
const OWNER = '@octo-org/design-system';
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const HAND_CSS = ':root { --hand-made: 1px; } /* test input: a stylesheet the team maintains by hand */\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = fs.realpathSync.native(await copyFixture('basic'));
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

// an approved proposal (test input)
function approvedProposal(): Proposal {
  const m = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });
  const p = clusterValues([m('color', '#101219', '--color-ink'), m('color', '#ffffff', '--color-card'), m('color', '#f5c542', '--color-amber'), m('dimension', '6px', '--izzy-radius-control')]);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  p.appearances = { light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card', 'color.action.primary': 'palette.amber' } };
  return p;
}
// a fresh home whose token source is only an approved proposal (no resolver, no registry), with `hand` files in dist/
async function proposalHome(hand: Record<string, string>): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const r = await home();
  fs.rmSync(path.join(r.root, 'tokens'), { recursive: true });
  write(r.root, PROPOSAL_PATH, JSON.stringify(approvedProposal(), null, 2) + '\n');
  for (const [rel, text] of Object.entries(hand)) write(r.root, rel, text);
  return r;
}

beforeEach(() => isolateGit());

describe('S3-4/S4-2: a proposal-backed first build replaces no file in dist/ it can not tell it made', { timeout: SLOW }, () => {
  for (const rel of ['dist/css/tokens.css', 'dist/css/aliases.css', 'dist/notes/readme.txt']) {
    it(`a hand-made ${rel} is a planning conflict, whichever path the new source decides`, async () => {
      const r = await proposalHome({ [rel]: HAND_CSS });
      const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
      const conflict = plan.conflicts.find((c) => c.path === rel);
      expect(conflict?.reason).toMatch(/izzy-ds can't tell it made it .*move it out of dist\/ \(or delete it\), then plan the setup again/);
      expect(read(r.root, rel)).toBe(HAND_CSS);
    });
  }

  it('names every destination outside dist/ in the build step', async () => {
    const r = await proposalHome({});
    const plan = await planSetup(r.root, opts({ owners: [OWNER] }), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toEqual([]);
    const description = buildStep(plan)!.description;
    for (const p of ['DESIGN.md', '.impeccable/design.json', 'specs/index.md', '.github/CODEOWNERS']) expect(description).toContain(p);
    expect(description).toContain('the files in dist/ the planned token source decides');
  });

  it("the plan's build refuses before its first write when a hand-made file appears in dist/ after planning", async () => {
    // the resolver is on disk (a home that ran planning, then the team added the stylesheet): runBuild's own gate
    const r = await home();
    const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toEqual([]);
    write(r.root, 'dist/css/tokens.css', HAND_CSS);
    // the fixture's config is on disk: run the build as the plan's step does (--only-delete given)
    const before = fs.readdirSync(r.root, { recursive: true }).length;
    const err = await runBuild(r.root, await loadConfig(r.root), generators, { allowDeletes: [] }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BuildError);
    expect((err as BuildError).message).toMatch(/^"dist\/css\/tokens.css" is already there, and izzy-ds can't tell it made it/);
    expect(read(r.root, 'dist/css/tokens.css')).toBe(HAND_CSS);
    expect(fs.readdirSync(r.root, { recursive: true }).length).toBe(before); // nothing written
  });

  it("replaces the kit's own outputs on a re-run: a built home plans and builds again", async () => {
    const r = await home();
    const config = await loadConfig(r.root);
    await runBuild(r.root, config, generators);
    // the stylesheet the kit wrote, as it wrote it, with a source that now builds it differently (another prefix): its
    // bytes hash to the digest the artifact recorded, so the kit's to replace (re-check 4 T1-3: a hand edit is refused,
    // codex4-a-build.test.ts)
    const before = read(r.root, 'dist/css/tokens.css');
    const result = await runBuild(r.root, { ...config, prefix: 'renamed' }, generators, { allowDeletes: [] });
    expect(result.written).toContain('dist/css/tokens.css');
    expect(read(r.root, 'dist/css/tokens.css')).not.toBe(before);
  });
});


describe('S4-11: an explicit --owners list naming no owner is refused', { timeout: SLOW }, () => {
  it('refuses --owners "," before planning, naming the way to keep the owners file', async () => {
    const r = await home();
    write(r.root, OWNERS_PATH, `${OWNER}\n`);
    const err = await planSetup(r.root, opts({ owners: [''] }), { adapters: [web()], env: r.env }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toBe(`--owners names no owner; give at least one (@user, @org/team or an email), or leave --owners out to keep ${OWNERS_PATH} as it is`);
  });
});

describe('S4-12: the unapproved-deletion refusal prints no partial command', { timeout: SLOW }, () => {
  it('asks to plan the setup again with the same command and options', async () => {
    const r = await home();
    const config = await loadConfig(r.root);
    await runBuild(r.root, config, generators);
    expect(fs.existsSync(path.join(r.root, 'dist/css/aliases.css'))).toBe(true);
    fs.rmSync(path.join(r.root, 'tokens/aliases.json')); // aliases.css becomes a deletable orphan
    const err = await runBuild(r.root, config, generators, { allowDeletes: [] }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as BuildError).message).toBe(
      '"dist/css/aliases.css" would be deleted by this build, but the approved plan didn\'t name it; plan the setup again (the same command, with the same options), then apply',
    );
    expect(fs.existsSync(path.join(r.root, 'dist/css/aliases.css'))).toBe(true);
  });
});

// Codex re-check 4 T4-10: the package's own files are never build destinations, so a packageDir under dist/ keeps its
// manifest and lockfile out of the proposal-backed scan; a generator that returns one is refused.
describe('T4-10: a packageDir under dist/ is not a build destination', { timeout: SLOW }, () => {
  it('a proposal-backed setup with packageDir dist/web plans with no conflict on its package.json or lockfile', async () => {
    const r = await proposalHome({ 'dist/web/package.json': PKG, 'dist/web/package-lock.json': LOCK });
    fs.rmSync(path.join(r.root, '.izzy-ds/config.json')); // a first setup: the config it plans names the packageDir
    const plan = await planSetup(r.root, opts({ packageDir: 'dist/web' }), { adapters: [web()], env: r.env });
    expect(plan.conflicts.filter((c) => c.path.startsWith('dist/web/'))).toEqual([]);
  });

  it('a hand-made file beside them is still a conflict', async () => {
    const r = await proposalHome({ 'dist/web/package.json': PKG, 'dist/web/package-lock.json': LOCK, 'dist/web/site.css': HAND_CSS });
    fs.rmSync(path.join(r.root, '.izzy-ds/config.json')); // a first setup: the config it plans names the packageDir
    const plan = await planSetup(r.root, opts({ packageDir: 'dist/web' }), { adapters: [web()], env: r.env });
    expect(plan.conflicts.map((c) => c.path)).toContain('dist/web/site.css');
  });

  it("generateAll refuses a generator that returns the package's own files, in any case spelling", async () => {
    const r = await home();
    const config = { ...(await loadConfig(r.root)), packageDir: 'dist/web' };
    for (const rel of ['dist/web/package.json', 'dist/web/Package-Lock.json', 'dist/web/node_modules/x/index.js']) {
      const gen = { name: 'test-input', roles: ['home', 'consumer'] as const, generate: async () => [{ path: rel, contents: 'x' }] };
      await expect(generateAll(r.root, config, [gen as never])).rejects.toThrow("one of the package's own files (packageDir dist/web), which the build never writes");
    }
  });
});
