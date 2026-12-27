import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkImpeccableRecord, readBundleVersion } from '../../src/lifecycle/impeccable.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { loadManifest, MANIFEST_PATH, parseManifest, saveManifest, type KitManifest } from '../../src/lifecycle/plan/manifest.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { writeImpeccableHooks } from './helpers/impeccable-hooks.js';

// Owner ruling 2026-11-27, option A: `npx impeccable@<pin> install` downloads the current skill bundle, so the SKILL.md
// version is never the pin. The manifest records what was installed; later reads compare the files with that record.
// The SKILL.md shapes below are what `npx impeccable@4.7.0 install` wrote on 2026-11-26 (ledger t4/impeccable-install.log):
// the Claude Code and Cursor installs hold `version:`, the Codex one `metadata.version`; the bundle was 4.11.1.
const CLAUDE_SKILL = (v: string) => `---\nname: impeccable\nversion: ${v}\n---\n# impeccable\n`;
const CODEX_SKILL = (v: string) => `---\nname: impeccable\nmetadata:\n  version: ${v}\n---\n# impeccable\n`;
const CLAUDE_FILE = '.claude/skills/impeccable/SKILL.md';
const CODEX_FILE = '.agents/skills/impeccable/SKILL.md';
const CLI = 'npx izzy-ds@0.0.0';

const run = (providers: string): ApplyStep => ({ kind: 'run', command: ['npx', 'impeccable@4.7.0', 'install', '-y', `--providers=${providers}`, '--scope=project'], description: 'install impeccable' });
const emptyManifest = (): KitManifest => ({ version: 1, kit: '', files: {}, blocks: {} });

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});

describe('the manifest holds what the impeccable install put on disk', () => {
  it('accepts a record, and a manifest without one stays as it was', () => {
    const rec = { installer: '4.7.0', bundles: { 'claude-code': '4.11.1', codex: '4.11.1' } };
    expect(parseManifest(JSON.stringify({ ...emptyManifest(), impeccable: rec })).impeccable).toEqual(rec);
    expect(parseManifest(JSON.stringify(emptyManifest()))).toEqual(emptyManifest());
  });

  it.each([
    ['an installer that is not a semver version', { installer: 'latest', bundles: {} }],
    ['a bundle that is not a semver version', { installer: '4.7.0', bundles: { codex: '4.11' } }],
    ['an agent izzy-ds does not know', { installer: '4.7.0', bundles: { gemini: '4.11.1' } }],
    ['a key the schema does not know', { installer: '4.7.0', bundles: {}, extra: 1 }],
    ['no installer', { bundles: {} }],
  ])('refuses %s', (_why, impeccable) => {
    expect(() => parseManifest(JSON.stringify({ ...emptyManifest(), impeccable }))).toThrow(PlanError);
  });
});

describe('apply records the bundle the install step left on disk', () => {
  it('records the installer pin and each agent’s bundle version, read after the run step succeeded', async () => {
    const step = run('claude,codex');
    const plan = await planned(f, draft('init', [step]));
    const r = fakeRunner(async () => {
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      await writeRepoFile(f.root, CODEX_FILE, CODEX_SKILL('4.11.1'));
      return 0;
    });
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }))).status).toBe('applied');
    expect((await loadManifest(f.root)).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1', codex: '4.11.1' } });
  });

  it('records per agent where the bundles differ', async () => {
    const plan = await planned(f, draft('init', [run('claude,codex')]));
    const r = fakeRunner(async () => {
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      await writeRepoFile(f.root, CODEX_FILE, CODEX_SKILL('4.10.0'));
      return 0;
    });
    await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }));
    expect((await loadManifest(f.root)).impeccable?.bundles).toEqual({ 'claude-code': '4.11.1', codex: '4.10.0' });
  });

  it('keeps the agents this install did not touch, and replaces the ones it did', async () => {
    await saveManifest(f.root, { ...emptyManifest(), impeccable: { installer: '4.6.0', bundles: { 'claude-code': '4.9.0', cursor: '4.9.0' } } });
    const plan = await planned(f, draft('init', [run('claude')]));
    const r = fakeRunner(async () => {
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      return 0;
    });
    await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }));
    expect((await loadManifest(f.root)).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1', cursor: '4.9.0' } });
  });

  it('records nothing for an agent whose installed skill holds no readable version', async () => {
    const plan = await planned(f, draft('init', [run('claude,codex')]));
    const r = fakeRunner(async () => {
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      await writeRepoFile(f.root, CODEX_FILE, '---\nname: impeccable\n---\n');
      return 0;
    });
    await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }));
    expect((await loadManifest(f.root)).impeccable?.bundles).toEqual({ 'claude-code': '4.11.1' });
  });

  it('writes no record when the run step fails, and a rolled-back apply leaves the manifest as it was', async () => {
    await saveManifest(f.root, { ...emptyManifest(), kit: 'before' });
    const before = readFileSync(path.join(realpathSync.native(f.root), MANIFEST_PATH), 'utf8');
    const plan = await planned(f, draft('init', [run('claude')]));
    const r = fakeRunner(async () => {
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      return 1;
    });
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }))).rejects.toThrow(/exited with code 1/);
    expect(readFileSync(path.join(realpathSync.native(f.root), MANIFEST_PATH), 'utf8')).toBe(before);
    expect((await loadManifest(f.root)).impeccable).toBeUndefined();
  });

  it('writes no record when a later step fails after the install succeeded', async () => {
    const later: ApplyStep = { kind: 'run', command: ['izzy-ds', 'build', '--only-delete=', '--only-write='], description: 'build' };
    const plan = await planned(f, draft('init', [run('claude'), later]));
    const r = fakeRunner(async (argv) => {
      if (argv[0] === 'izzy-ds') return 1;
      await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
      return 0;
    });
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true }))).rejects.toThrow(/step 2 failed/);
    expect((await loadManifest(f.root)).impeccable).toBeUndefined();
  });

  it('a plan with no impeccable step leaves a recorded value alone', async () => {
    const rec = { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } };
    await saveManifest(f.root, { ...emptyManifest(), impeccable: rec });
    const other: ApplyStep = { kind: 'run', command: ['izzy-ds', 'build', '--only-delete=', '--only-write='], description: 'build' };
    const plan = await planned(f, draft('init', [other]));
    await applyPlan(f.root, applyOpts(f, plan, { consented: true }));
    expect((await loadManifest(f.root)).impeccable).toEqual(rec);
  });
});

describe('readBundleVersion', () => {
  it('reads one agent’s skill file, not the first that exists', async () => {
    await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
    await writeRepoFile(f.root, CODEX_FILE, CODEX_SKILL('4.10.0'));
    expect(await readBundleVersion(f.root, 'codex')).toBe('4.10.0');
    expect(await readBundleVersion(f.root, 'claude-code')).toBe('4.11.1');
    expect(await readBundleVersion(f.root, 'cursor')).toBeNull();
  });
});

describe('checkImpeccableRecord compares the files on disk with the recorded bundle', () => {
  const recorded = (bundles: Record<string, string>): KitManifest => ({ ...emptyManifest(), impeccable: { installer: '4.7.0', bundles } });

  it('is fine when the file holds the recorded version', async () => {
    await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
    writeImpeccableHooks(f.root, 'claude-code');
    expect(await checkImpeccableRecord(f.root, recorded({ 'claude-code': '4.11.1' }), CLI)).toEqual([{ agent: 'claude-code', state: 'ok', recorded: '4.11.1', onDisk: '4.11.1', message: null }]);
  });

  it('reports drift, naming both versions and the command that installs it again', async () => {
    await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.12.0'));
    const [one] = await checkImpeccableRecord(f.root, recorded({ 'claude-code': '4.11.1' }), CLI);
    expect(one).toMatchObject({ agent: 'claude-code', state: 'drift', recorded: '4.11.1', onDisk: '4.12.0' });
    expect(one!.message).toContain('4.11.1');
    expect(one!.message).toContain('4.12.0');
    expect(one!.message).toContain(`${CLI} init --agents claude-code`);
  });

  it('reports drift when the recorded skill is gone, with no on-disk version', async () => {
    const [one] = await checkImpeccableRecord(f.root, recorded({ codex: '4.11.1' }), CLI);
    expect(one).toMatchObject({ agent: 'codex', state: 'drift', recorded: '4.11.1', onDisk: null });
    expect(one!.message).toContain(CODEX_FILE);
  });

  it('says a skill on disk is not recorded, and how to record it, in an older manifest or after a hand install', async () => {
    await writeRepoFile(f.root, CODEX_FILE, CODEX_SKILL('4.11.1'));
    const [one] = await checkImpeccableRecord(f.root, emptyManifest(), CLI);
    expect(one).toMatchObject({ agent: 'codex', state: 'unrecorded', recorded: null, onDisk: '4.11.1' });
    expect(one!.message).toContain('not recorded');
    expect(one!.message).toContain(`${CLI} init --agents codex`);
  });

  it('says nothing about an agent with neither a record nor a skill', async () => {
    expect(await checkImpeccableRecord(f.root, emptyManifest(), CLI)).toEqual([]);
  });

  it('never compares the bundle with the installer pin', async () => {
    await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1'));
    writeImpeccableHooks(f.root, 'claude-code');
    const manifest = recorded({ 'claude-code': '4.11.1' }); // installer 4.7.0 differs from the bundle, and that is fine
    expect((await checkImpeccableRecord(f.root, manifest, CLI)).map((x) => x.state)).toEqual(['ok']);
  });
});
