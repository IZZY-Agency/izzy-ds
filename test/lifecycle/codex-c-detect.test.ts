// Codex whole-branch review, group c: detect.ts (A3-1, A3-2, A3-4). Every file, name and path below is a test input.
import { realpathSync } from 'node:fs';
import { rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PackageManagerError, assertPackageDir, assertInstallTarget, detectPackageManager } from '../../src/lifecycle/detect.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

// the plan's approved lockfile (assertInstallTarget's required `approved`): package-lock.json holding `{}`, the test input
const APPROVED = { path: 'package-lock.json', digests: [sha256(Buffer.from('{}'))] };
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

describe('A3-1: the lockfile the install rewrites is a plain file at its named place', () => {
  it('refuses a symlinked package-lock.json, inside or outside the repository', async () => {
    const other = await repo({ 'package-lock.json': '{"other":true}' });
    const root = await repo({ 'package.json': '{"name":"site"}' });
    await symlink(path.join(other, 'package-lock.json'), path.join(root, 'package-lock.json'));
    const err = await refusal(detectPackageManager(root));
    expect(err).toBeInstanceOf(PackageManagerError);
    expect(err!.message).toBe('package-lock.json is a symlink; the install rewrites it through the link, so make it a plain file');
  });

  it('refuses a symlinked lockfile of a nested packageDir, and one linked inside the repository', async () => {
    const root = await repo({ 'web/package.json': '{"name":"web"}', 'real.yaml': 'lockfileVersion: 9' });
    await symlink('../real.yaml', path.join(root, 'web/pnpm-lock.yaml'));
    const err = await refusal(detectPackageManager(root, 'web'));
    expect(err!.message).toBe('web/pnpm-lock.yaml is a symlink; the install rewrites it through the link, so make it a plain file');
  });

  it('assertInstallTarget passes a plain lockfile and refuses one replaced by a link or removed after planning', async () => {
    const root = await repo({ 'package.json': '{"name":"site"}', 'package-lock.json': '{}' });
    await expect(assertInstallTarget(root, '.', 'npm', APPROVED)).resolves.toBe(path.join(realpathSync.native(root)));
    const other = await repo({ 'x.json': '{}' });
    await rm(path.join(root, 'package-lock.json'));
    const gone = await refusal(assertInstallTarget(root, '.', 'npm', APPROVED));
    expect(gone).toBeInstanceOf(PlanError);
    expect(gone!.message).toBe("package-lock.json isn't a plain file any more; plan the command again");
    await symlink(path.join(other, 'x.json'), path.join(root, 'package-lock.json'));
    const linked = await refusal(assertInstallTarget(root, '.', 'npm', APPROVED));
    expect(linked!.message).toBe("package-lock.json isn't a plain file any more; plan the command again");
  });

  it('assertInstallTarget refuses a lockfile that appeared beside the planned one (npm-shrinkwrap.json)', async () => {
    const root = await repo({ 'package.json': '{"name":"site"}', 'package-lock.json': '{}' });
    await writeFile(path.join(root, 'npm-shrinkwrap.json'), '{}');
    const err = await refusal(assertInstallTarget(root, '.', 'npm', APPROVED));
    expect(err!.message).toBe('npm-shrinkwrap.json is there now and npm would rewrite it instead of package-lock.json; plan the command again');
  });
});

describe('A3-2: npm-shrinkwrap.json takes precedence over package-lock.json', () => {
  it('refuses both together, naming the file npm writes', async () => {
    const root = await repo({ 'package.json': '{"name":"site"}', 'package-lock.json': '{}', 'npm-shrinkwrap.json': '{}' });
    const err = await refusal(detectPackageManager(root));
    expect(err).toBeInstanceOf(PackageManagerError);
    expect(err!.message).toBe(
      "npm-shrinkwrap.json isn't supported in izzy-ds 0.1 (npm reads and rewrites it instead of package-lock.json); replace it with package-lock.json",
    );
  });

  it('refuses a shrinkwrap alone, never reporting no lockfile', async () => {
    const root = await repo({ 'web/package.json': '{"name":"site"}', 'web/npm-shrinkwrap.json': '{}' });
    const err = await refusal(detectPackageManager(root, 'web'));
    expect(err!.message).toBe(
      "web/npm-shrinkwrap.json isn't supported in izzy-ds 0.1 (npm reads and rewrites it instead of web/package-lock.json); replace it with web/package-lock.json",
    );
  });
});

describe('A3-4: packageDir words the CI workflow refuses are refused before any plan', () => {
  for (const [dir, word] of [
    ['apps/id-token-service', 'id-token'],
    ['apps/secrets.portal', 'secrets.'],
  ] as const) {
    it(`${dir}: detection and the config gate name ${word}`, async () => {
      const root = await repo({ [`${dir}/package.json`]: '{"name":"x"}', [`${dir}/package-lock.json`]: '{}' });
      const message = `packageDir ${dir} can't hold \`${word}\`: the CI hygiene rules refuse any workflow whose text holds it; move the package to another folder`;
      const err = await refusal(detectPackageManager(root, dir));
      expect(err).toBeInstanceOf(PackageManagerError);
      expect(err!.message).toBe(message);
      let thrown: unknown = null;
      try {
        assertPackageDir(dir, '.izzy-ds/config.json');
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(PlanError);
      expect((thrown as Error).message).toBe(`${message} (in .izzy-ds/config.json)`);
    });
  }

  it('a dir that only looks close (id_token, secrets) still passes', async () => {
    const root = await repo({ 'apps/id_token/package.json': '{}', 'apps/id_token/package-lock.json': '{}' });
    expect((await detectPackageManager(root, 'apps/id_token')).pm).toBe('npm');
    expect(() => assertPackageDir('apps/secrets')).not.toThrow();
  });
});
