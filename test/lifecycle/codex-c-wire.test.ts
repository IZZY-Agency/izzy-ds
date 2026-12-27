// Codex whole-branch review, group c: the wire plan (A3-11, A4-18, IMP-2, IMP-3). Every file, version, name and path
// below is a test input. The SKILL.md shape is what `npx impeccable@4.7.0 install` wrote on 2026-11-26.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { launcherRuns } from '../../src/lifecycle/package.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { fakeRunner } from './helpers/apply-fixture.js';
import { CMD_SHIM } from './helpers/install-kit.js';
import { limit } from '../helpers/limits.js';
import { writeImpeccableHooks } from './helpers/impeccable-hooks.js';

const SLOW = limit(60_000);
const VERSION = kitVersion();
const PLANNED = '2026-11-27T00:00:00.000Z';
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const SKILL = (v: string) => `---\nname: impeccable\nversion: ${v}\n---\n# impeccable (test input)\n`;
const SKILL_FILE = '.claude/skills/impeccable/SKILL.md';

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
}
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
function repo(dir = '.'): Repo {
  const root = tempDir('izzy-ds-cxc-');
  const at = (p: string) => (dir === '.' ? p : `${dir}/${p}`);
  write(root, at('package.json'), PKG);
  write(root, at('package-lock.json'), LOCK);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
const wire = (r: Repo, opts: Partial<Parameters<typeof planWire>[2]> = {}) => planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'], ...opts }, { adapters: [], env: r.env });
const runs = (plan: Plan) => plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command.join(' ')] : []));
async function apply(r: Repo, plan: Plan, onRun: (argv: string[]) => void = () => {}): Promise<void> {
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan);
  const runner = fakeRunner((argv) => (onRun(argv), 0)).runner;
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => '2026-11-27', runner });
  expect(result.status).toBe('applied');
}
// what the package manager's install leaves under <dir>/node_modules; `parts` picks which pieces exist
function installKit(root: string, dir: string, parts: { launcher: boolean; script: boolean }): void {
  const mods = path.join(root, ...(dir === '.' ? [] : [dir]), 'node_modules');
  write(mods, 'izzy-ds/package.json', JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  if (parts.script) {
    write(mods, 'izzy-ds/dist/cli/index.js', '#!/usr/bin/env node\n');
    fs.chmodSync(path.join(mods, 'izzy-ds/dist/cli/index.js'), 0o755); // as a package manager leaves a bin (R3-9)
  }
  if (parts.launcher) {
    fs.mkdirSync(path.join(mods, '.bin'), { recursive: true });
    if (process.platform === 'win32') fs.writeFileSync(path.join(mods, '.bin/izzy-ds.cmd'), CMD_SHIM);
    else fs.symlinkSync('../izzy-ds/dist/cli/index.js', path.join(mods, '.bin/izzy-ds'));
  }
}
const recordSkill = async (r: Repo, bundle: string) => {
  writeImpeccableHooks(r.root, 'claude-code');
  await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': bundle } } });
};

beforeEach(() => isolateGit());
afterEach(() => undefined);

describe('A3-11: a re-run skips the install only when the local launcher runs', { timeout: SLOW }, () => {
  it('a package manifest without its launcher, or a launcher whose script is gone, keeps the install', async () => {
    const r = repo();
    await apply(r, await wire(r));
    write(r.root, SKILL_FILE, SKILL('4.11.1'));
    await recordSkill(r, '4.11.1');

    installKit(r.root, '.', { launcher: false, script: true });
    expect(await launcherRuns(r.root, '.')).toBe(false);
    expect(runs(await wire(r))).toEqual(['npm install']);

    fs.rmSync(path.join(r.root, 'node_modules'), { recursive: true });
    installKit(r.root, '.', { launcher: true, script: false });
    expect(await launcherRuns(r.root, '.')).toBe(false);
    expect(runs(await wire(r))).toEqual(['npm install']);

    fs.rmSync(path.join(r.root, 'node_modules'), { recursive: true });
    installKit(r.root, '.', { launcher: true, script: true });
    expect(await launcherRuns(r.root, '.')).toBe(true);
    expect(await wire(r)).toEqual(expect.objectContaining({ steps: [], conflicts: [] }));
  });

  it('initCommand does not report a repository without the launcher as already wired', async () => {
    const r = repo();
    await apply(r, await wire(r));
    write(r.root, SKILL_FILE, SKILL('4.11.1'));
    await recordSkill(r, '4.11.1');
    installKit(r.root, '.', { launcher: false, script: true });
    const out = fakeIO(r.root, r.env);
    expect(await initCommand({ agents: 'claude-code' }, out, { adapters: [] })).toBe(0);
    expect(out.stdout.join('')).not.toContain('already wired');
    expect(out.stdout.join('')).toContain('Plan written');
  });
});

describe('A4-18: the scaffold line carries the platform choice as one shell word', () => {
  it("an explicit empty --platforms prints as --platforms ''", async () => {
    const r = repo();
    expect((await wire(r, { platforms: [] })).next[2]).toBe(`Then run ./node_modules/.bin/izzy-ds init --scaffold --agents claude-code --platforms '' --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).`);
    expect((await wire(r, { platforms: ['web', 'ios'] })).next[2]).toContain(' --platforms web,ios --role <');
  });
});

describe('IMP-2 / IMP-3: init reports drift as an error and an unrecorded install as a note, and its repair works', { timeout: SLOW }, () => {
  it('drift: an error note naming both versions, and the plan installs impeccable again', async () => {
    const r = repo();
    await apply(r, await wire(r));
    write(r.root, SKILL_FILE, SKILL('4.12.0'));
    await recordSkill(r, '4.11.1');
    const plan = await wire(r);
    expect(runs(plan).at(-1)).toMatch(/^npx impeccable@/);
    expect(plan.notes).toContain(
      `error: impeccable changed since izzy-ds installed it: the manifest recorded 4.11.1, ${SKILL_FILE} holds 4.12.0; run npx izzy-ds@${VERSION} init --agents claude-code to install it again and record it`,
    );
  });

  it('drift: init prints the error note as an error line, not as `note: error: …` (cross item c/6)', async () => {
    const r = repo();
    await apply(r, await wire(r));
    write(r.root, SKILL_FILE, SKILL('4.12.0'));
    await recordSkill(r, '4.11.1');
    const out = fakeIO(r.root, r.env);
    await initCommand({ agents: 'claude-code' }, out, { adapters: [] });
    const printed = out.stdout.join('');
    expect(printed).toMatch(/^error: impeccable changed since izzy-ds installed it: /m);
    expect(printed).not.toContain('note: error:');
  });

  it('unrecorded: a note; applying the plan records the bundle, so the next init leaves the installer out', async () => {
    const r = repo();
    write(r.root, SKILL_FILE, SKILL('4.11.1')); // installed by hand before izzy-ds
    writeImpeccableHooks(r.root, 'claude-code');
    const first = await wire(r);
    expect(first.notes).toContain(
      `impeccable 4.11.1 in ${SKILL_FILE} is not recorded in the manifest (an older manifest, or installed by hand); run npx izzy-ds@${VERSION} init --agents claude-code to install it again and record it`,
    );
    await apply(r, first); // the fake runner leaves the 4.11.1 skill as the installer would have
    expect((await loadManifest(r.root)).impeccable?.bundles['claude-code']).toBe('4.11.1');
    const again = await wire(r);
    expect(runs(again).filter((c) => c.startsWith('npx impeccable@'))).toEqual([]);
    expect(again.notes.filter((n) => n.includes('impeccable'))).toEqual([]);
  });

  it('a nested packageDir wired before scaffold: the repair names --package-dir', async () => {
    const r = repo('apps/web');
    await apply(r, await wire(r, { packageDir: 'apps/web' }));
    write(r.root, SKILL_FILE, SKILL('4.12.0'));
    await recordSkill(r, '4.11.1');
    const plan = await wire(r, { packageDir: 'apps/web' });
    expect(plan.notes.join('\n')).toContain(`run npx izzy-ds@${VERSION} init --package-dir apps/web --agents claude-code to install it again`);
  });
});
