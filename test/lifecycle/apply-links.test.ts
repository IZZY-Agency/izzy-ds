import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan } from '../../src/lifecycle/plan/apply.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';

// Security review I-1 and M-4: a link made after the plan was checked can't lead a write anywhere the plan check
// wouldn't have allowed. Every repo, link and plan below is a test input. Links need elevated rights on Windows.
describe.skipIf(process.platform === 'win32')('links made after planning', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  });
  afterEach(async () => {
    await dropFixture(f);
  });
  const KIT = '.izzy-ds/android/kit.xml';

  for (const target of ['.github/workflows', '.vscode', 'docs', 'src']) {
    it(`I-1: refuses a kit create once .izzy-ds/android is a link to ${target}, before writing anything`, async () => {
      await writeRepoFile(f.root, `${target}/team.txt`, 'the team keeps this folder\n');
      const plan = await planned(f, draft('init', [{ kind: 'create', path: KIT, contents: '<kit/>\n', owner: 'kit' }]));
      await symlink(path.relative(path.join(f.root, '.izzy-ds'), path.join(f.root, target)), path.join(f.root, '.izzy-ds/android'));
      const before = await readTree(f.root);
      await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'kit-through-link' });
      expect(await readTree(f.root)).toEqual(before);
      expect(existsSync(path.join(f.root, target, 'kit.xml'))).toBe(false);
    });
  }

  it('I-1: refuses a kit create through a link a run step swaps in mid-apply, and rolls back', async () => {
    await writeRepoFile(f.root, 'src/app.tsx', 'export const app = 1;\n');
    const plan = await planned(
      f,
      draft(
        'init',
        [
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
          { kind: 'create', path: KIT, contents: '<kit/>\n', owner: 'kit' },
        ],
        { packageManager: 'npm' },
      ),
    );
    const run = fakeRunner(async () => {
      await symlink('../src', path.join(f.root, '.izzy-ds/android'));
      return 0;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).stepIndex).toBe(1);
    expect((err as Error).message).toContain('rule kit-through-link');
    expect(existsSync(path.join(f.root, 'src/kit.xml'))).toBe(false);
  });

  it('I-1: refuses a kit delete once its folder is a link (guard: the class check already refuses it)', async () => {
    await writeRepoFile(f.root, '.izzy-ds/android/old.xml', '<old/>\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { '.izzy-ds/android/old.xml': { digest: sha256('<old/>\n'), source: null } }, blocks: {} });
    const plan = await planned(f, draft('update', [{ kind: 'delete', path: '.izzy-ds/android/old.xml', digest: sha256('<old/>\n'), description: 'retired' }]));
    await mkdir(path.join(f.root, 'src'));
    await rename(path.join(f.root, '.izzy-ds/android'), path.join(f.root, 'src/android'));
    await symlink('../src/android', path.join(f.root, '.izzy-ds/android'));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({ name: 'OwnershipError' });
    expect(readFileSync(path.join(f.root, 'src/android/old.xml'), 'utf8')).toBe('<old/>\n');
  });

  it('M-4: reads the links again after a run step, so a later write through a link it made is refused', async () => {
    // AGENTS.md -> .izzy-ds/android/AGENTS.md makes the kit file an agent file (round 8, R7-2): update may not delete it
    await writeRepoFile(f.root, '.izzy-ds/android/AGENTS.md', 'kit text\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { '.izzy-ds/android/AGENTS.md': { digest: sha256('kit text\n'), source: null } }, blocks: {} });
    const plan = await planned(
      f,
      draft(
        'update',
        [
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
          { kind: 'delete', path: '.izzy-ds/android/AGENTS.md', digest: sha256('kit text\n'), description: 'retired' },
        ],
        { packageManager: 'npm' },
      ),
    );
    const run = fakeRunner(async () => {
      await symlink('.izzy-ds/android/AGENTS.md', path.join(f.root, 'AGENTS.md'));
      return 0;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toContain('rule project-delete');
    expect(readFileSync(path.join(f.root, '.izzy-ds/android/AGENTS.md'), 'utf8')).toBe('kit text\n');
  });
});
