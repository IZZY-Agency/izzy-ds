// Review 2 of PR #66 (Z03, Z09): remove on a real web project. init is the real wire plan, then the real setup plan with
// the registered web adapter, each applied; then `remove` is planned. The token fixture is the labelled basic fixture
// (test/fixtures/tokens/basic), the web app the labelled web-install-astro fixture; every other file and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { removeCommand } from '../../src/cli/commands/remove.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { leftEditNote, planRemove } from '../../src/lifecycle/remove.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { fakeRunner } from './helpers/apply-fixture.js';

const SLOW = 180_000; // two whole init plans and a remove, applied; other workers load this machine
const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
const DATE = '2026-12-05'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = (root: string) => JSON.parse(read(root, 'package.json')) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> };

const opts: SetupOptions = {
  createdAt: PLANNED,
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: ['@octo-org/design-system'], // test input
  platforms: ['web'],
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
};

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
}

beforeEach(() => isolateGit());

// the basic token fixture with the web-install-astro app; `devDependencies` (test input) is written into its package.json first
async function webRepo(devDependencies?: Record<string, string>): Promise<Repo> {
  const root = fs.realpathSync.native(await copyFixture('basic'));
  fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
  for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
  if (devDependencies !== undefined) write(root, 'package.json', JSON.stringify({ ...pkg(root), devDependencies }, null, 2) + '\n');
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the remove tests.\n');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

async function applied(r: Repo, plan: Plan): Promise<void> {
  expect(plan.conflicts).toEqual([]);
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan, r.env);
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });
  expect(result.status).toBe('applied');
}
const wire = async (r: Repo) => applied(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [webAdapter], env: r.env }));
async function initialised(r: Repo): Promise<void> {
  await wire(r);
  await applied(r, await planSetup(r.root, opts, { adapters: [webAdapter], env: r.env }));
}
const removal = (r: Repo) => planRemove(r.root, { createdAt: `${DATE}T10:00:00.000Z` }, { env: r.env });
// the setup's tool pins, as the journal holds them
async function toolPins(r: Repo) {
  const edits = (await loadJournal(r.root)).entries.flatMap((e) => e.edits).filter((e) => e.path === 'package.json' && e.reverse === undefined);
  expect(edits).toHaveLength(1);
  return edits[0]!;
}

describe('Z03: remove on a real web project with its tool pins', { timeout: SLOW }, () => {
  it('(a) nothing changed since init: package.json is given back exactly, with no note', async () => {
    const r = await webRepo();
    const before = read(r.root, 'package.json');
    await initialised(r);
    const plan = await removal(r);
    expect(plan.conflicts).toEqual([]);
    const step = plan.steps.findLast((s) => s.kind === 'integrate' && s.path === 'package.json'); // setup's inverse, then wire's
    expect(step).toMatchObject({ after: before });
    expect(plan.notes.some((n) => n.startsWith('left:'))).toBe(false);
  });

  it('(b) a dependency the team added after setup: the tool pins are left and named, izzy-ds goes, and remove applies', async () => {
    const r = await webRepo();
    await initialised(r);
    const pins = await toolPins(r);
    const now = pkg(r.root);
    write(r.root, 'package.json', JSON.stringify({ ...now, devDependencies: { ...now.devDependencies, 'left-pad': '1.3.0' } }, null, 2) + '\n'); // test input
    const plan = await removal(r);
    expect(plan.conflicts).toEqual([]);
    expect(plan.notes).toContain(leftEditNote(pins.path, pins.description));

    expect(await removeCommand({}, fakeIO(r.root, r.env), {})).toBe(0);
    const io = fakeIO(r.root, r.env);
    expect(await applyCommand({ yes: true }, io, { confirm: { isTTY: false, confirm: () => Promise.reject(new Error('not asked')) }, runner: fakeRunner().runner })).toBe(0);
    expect(fs.existsSync(path.join(r.root, JOURNAL_PATH))).toBe(false);
    const dev = pkg(r.root).devDependencies!;
    expect(dev['izzy-ds']).toBeUndefined();
    expect(dev['left-pad']).toBe('1.3.0');
    expect(dev.stylelint).toBeDefined(); // the project's to keep or delete
    expect(io.stdout.join('')).toContain(leftEditNote(pins.path, pins.description));
  });

  it('(c) a tool the project already had at a compatible range: left and named, never a conflict', async () => {
    const r = await webRepo({ stylelint: '^17.0.0' }); // test input: a range the pin replaces
    await initialised(r);
    const pins = await toolPins(r);
    const plan = await removal(r);
    expect(plan.conflicts).toEqual([]);
    expect(plan.notes).toContain(leftEditNote(pins.path, pins.description));
    const step = plan.steps.findLast((s) => s.kind === 'integrate' && s.path === 'package.json');
    expect(step).toBeDefined();
    expect(JSON.parse((step as { after: string }).after).devDependencies['izzy-ds']).toBeUndefined();
  });

  it('(d) izzy-ds pinned again by a later wire: its reversal applies, the setup pins are left and named', async () => {
    const r = await webRepo();
    await initialised(r);
    const pins = await toolPins(r);
    const now = pkg(r.root);
    write(r.root, 'package.json', JSON.stringify({ ...now, devDependencies: { ...now.devDependencies, 'izzy-ds': '^0.0.0' } }, null, 2) + '\n'); // test input: a range a second wire replaces
    await wire(r);
    const plan = await removal(r);
    expect(plan.conflicts).toEqual([]);
    expect(plan.notes).toContain(leftEditNote(pins.path, pins.description));
  });
});

describe('Z09: a journal written by the current commands', { timeout: SLOW }, () => {
  it('every json-unset of a dependency has its created list (wire, setup, then wire again)', async () => {
    const r = await webRepo();
    await initialised(r);
    await wire(r);
    const unsets = (await loadJournal(r.root)).entries.flatMap((e) => e.edits).flatMap((e) => (e.reverse?.kind === 'json-unset' && e.path.endsWith('package.json') ? [e.reverse] : []));
    expect(unsets.length).toBeGreaterThanOrEqual(1);
    for (const u of unsets) expect(Array.isArray(u.created)).toBe(true);
  });
});
