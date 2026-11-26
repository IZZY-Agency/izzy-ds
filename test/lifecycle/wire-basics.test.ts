import { existsSync } from 'node:fs';
import { mkdir, symlink, truncate } from 'node:fs/promises';
import { readTextHeadSafe } from '../../src/core/safe-fs.js';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCompat, type Compat } from '../../src/core/compat.js';
import { PackageManagerError, detectAgents, detectPackageManager, detectPlatforms } from '../../src/lifecycle/detect.js';
import { IMPECCABLE_RELEASES, impeccableInstall, installedImpeccableVersion } from '../../src/lifecycle/impeccable.js';
import { upsertBlock, blockTextProblem } from '../../src/lifecycle/plan/blocks.js';
import { REGENERATED_KIT_BLOCKS, applyReversal } from '../../src/lifecycle/plan/ownership.js';
import { reversalSchema } from '../../src/lifecycle/plan/plan-file.js';
import { assertRunAllowed } from '../../src/lifecycle/plan/run.js';
import type { ApplyStep, Conflict } from '../../src/lifecycle/plan/types.js';
import { devDependencyStep, installStep } from '../../src/lifecycle/wire/deps.js';
import { STATE_IGNORE_MARKER, gitignoreBlock, gitignoreStep } from '../../src/lifecycle/wire/gitignore.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

// Every file, version, name and path below is a test input.
const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('detectAgents', () => {
  it('detects each agent from its marker, and none in an empty repo', async () => {
    expect(await detectAgents(await repo({ 'README.md': 'x' }))).toEqual([]);
    expect(await detectAgents(await repo({ '.claude/settings.json': '{}' }))).toEqual(['claude-code']);
    expect(await detectAgents(await repo({ 'CLAUDE.md': '# c' }))).toEqual(['claude-code']);
    expect(await detectAgents(await repo({ '.codex/config.toml': '' }))).toEqual(['codex']);
    expect(await detectAgents(await repo({ 'AGENTS.md': '# a' }))).toEqual(['codex']);
    expect(await detectAgents(await repo({ '.cursor/rules/x.mdc': '' }))).toEqual(['cursor']);
  });

  it('lists several in a fixed order', async () => {
    expect(await detectAgents(await repo({ '.cursor/x': '', 'AGENTS.md': '', 'CLAUDE.md': '' }))).toEqual(['claude-code', 'codex', 'cursor']);
  });

  it('does not take a file for a folder marker, or a folder for a file marker', async () => {
    expect(await detectAgents(await repo({ '.claude': 'a file', 'CLAUDE.md/x': '' }))).toEqual([]);
  });
});

describe('detectPlatforms', () => {
  it('returns the platforms whose adapter detects the repo', async () => {
    const root = await repo({ 'README.md': 'x' });
    expect(await detectPlatforms(root, [lifecycleStub('web', { detect: true }), lifecycleStub('ios')])).toEqual(['web']);
  });
  it('returns [] when none detects', async () => {
    const root = await repo({ 'README.md': 'x' });
    expect(await detectPlatforms(root, [lifecycleStub('web'), lifecycleStub('ios')])).toEqual([]);
  });
});

describe('detectPackageManager', () => {
  const refused = async (root: string, message: string, packageDir?: string) => {
    const err = await detectPackageManager(root, packageDir).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PackageManagerError);
    expect((err as Error).message).toBe(message);
  };
  const PNPM_FIELD = JSON.stringify({ name: 'site', packageManager: 'pnpm@10.0.0' });
  const YARN_FIELD = JSON.stringify({ name: 'site', packageManager: 'yarn@4.0.0' });
  const YARN1_FIELD = JSON.stringify({ name: 'site', packageManager: 'yarn@1.22.22' });
  const PNP_MSG = "Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml";
  const YARN_FIELD_MSG = 'add "packageManager": "yarn@<exact version>" to package.json so CI installs that exact version through Corepack';

  it('npm for package-lock.json, with the lockfile path and no packageManager field', async () => {
    const root = await repo({ 'package-lock.json': '{}', 'package.json': '{"name":"site"}' });
    expect(await detectPackageManager(root)).toEqual({ pm: 'npm', lockfile: 'package-lock.json', packageManagerField: null });
  });

  it('npm for a package-lock.json with no package.json at all', async () => {
    expect((await detectPackageManager(await repo({ 'package-lock.json': '{}' }))).pm).toBe('npm');
  });

  it('pnpm for pnpm-lock.yaml with an exact packageManager field', async () => {
    const root = await repo({ 'pnpm-lock.yaml': 'lockfileVersion: 9\n', 'package.json': PNPM_FIELD });
    expect(await detectPackageManager(root)).toEqual({ pm: 'pnpm', lockfile: 'pnpm-lock.yaml', packageManagerField: 'pnpm@10.0.0' });
  });

  it('accepts a Corepack hash suffix', async () => {
    const field = 'pnpm@10.0.0+sha512.0123abcdef';
    const root = await repo({ 'pnpm-lock.yaml': '', 'package.json': JSON.stringify({ packageManager: field }) });
    expect((await detectPackageManager(root)).packageManagerField).toBe(field);
  });

  it('yarn-berry with .yarnrc.yml (node-modules or pnpm linker), yarn-classic for a 1.x packageManager field', async () => {
    const berry = await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: node-modules\n', 'package.json': YARN_FIELD });
    expect(await detectPackageManager(berry)).toEqual({ pm: 'yarn-berry', lockfile: 'yarn.lock', packageManagerField: 'yarn@4.0.0' });
    const viaPnpm = await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: pnpm # comment\n', 'package.json': YARN_FIELD });
    expect((await detectPackageManager(viaPnpm)).pm).toBe('yarn-berry');
    const classic = await repo({ 'yarn.lock': '', 'package.json': YARN1_FIELD });
    expect(await detectPackageManager(classic)).toEqual({ pm: 'yarn-classic', lockfile: 'yarn.lock', packageManagerField: 'yarn@1.22.22' });
  });

  it("decides classic or Berry by packageManager's major version, not by .yarnrc.yml", async () => {
    // Yarn 1 ignores .yarnrc.yml, so a leftover one does not make the project Berry (no --immutable for Yarn 1)
    const classicWithRc = await repo({ 'yarn.lock': '', '.yarnrc.yml': 'enableTelemetry: false\n', 'package.json': YARN1_FIELD });
    expect((await detectPackageManager(classicWithRc)).pm).toBe('yarn-classic');
    // what `corepack use yarn@4` leaves: no .yarnrc.yml, so Plug'n'Play, Berry's default
    await refused(await repo({ 'yarn.lock': '', 'package.json': YARN_FIELD }), PNP_MSG);
    await refused(await repo({ 'yarn.lock': '', 'package.json': JSON.stringify({ packageManager: 'yarn@2.4.3' }) }), PNP_MSG);
    const two = await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: "node-modules"\n', 'package.json': JSON.stringify({ packageManager: 'yarn@2.4.3' }) });
    expect((await detectPackageManager(two)).pm).toBe('yarn-berry');
  });

  it('reads nodeLinker from .yarnrc.yml in packageDir and each parent folder up to the root, the nearest one that sets it', async () => {
    const fromRoot = await repo({ '.yarnrc.yml': 'nodeLinker: node-modules\n', 'web/yarn.lock': '', 'web/package.json': YARN_FIELD });
    expect(await detectPackageManager(fromRoot, 'web')).toEqual({ pm: 'yarn-berry', lockfile: 'web/yarn.lock', packageManagerField: 'yarn@4.0.0' });
    const deep = await repo({ '.yarnrc.yml': 'nodeLinker: pnpm\n', 'apps/web/yarn.lock': '', 'apps/web/package.json': YARN_FIELD });
    expect((await detectPackageManager(deep, 'apps/web')).pm).toBe('yarn-berry');
    // a nearer file that doesn't set nodeLinker leaves the parent's in force
    const merged = await repo({ '.yarnrc.yml': 'nodeLinker: node-modules\n', 'web/.yarnrc.yml': 'enableTelemetry: false\n', 'web/yarn.lock': '', 'web/package.json': YARN_FIELD });
    expect((await detectPackageManager(merged, 'web')).pm).toBe('yarn-berry');
    const nearerWins = await repo({ '.yarnrc.yml': 'nodeLinker: pnp\n', 'web/.yarnrc.yml': 'nodeLinker: node-modules\n', 'web/yarn.lock': '', 'web/package.json': YARN_FIELD });
    expect((await detectPackageManager(nearerWins, 'web')).pm).toBe('yarn-berry');
    await refused(
      await repo({ '.yarnrc.yml': 'nodeLinker: node-modules\n', 'web/.yarnrc.yml': 'nodeLinker: pnp\n', 'web/yarn.lock': '', 'web/package.json': YARN_FIELD }),
      PNP_MSG,
      'web',
    );
    // a nearer file that can't be read as YAML can't be shown to leave the linker alone
    await refused(
      await repo({ '.yarnrc.yml': 'nodeLinker: node-modules\n', 'web/.yarnrc.yml': 'nodeLinker: [\n', 'web/yarn.lock': '', 'web/package.json': YARN_FIELD }),
      PNP_MSG,
      'web',
    );
  });

  it('without a packageManager field, keeps the .yarnrc.yml rule and then asks for the field', async () => {
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': 'enableTelemetry: false\n', 'package.json': '{}' }), PNP_MSG);
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: node-modules\n', 'package.json': '{}' }), YARN_FIELD_MSG);
    await refused(await repo({ 'yarn.lock': '', 'package.json': '{}' }), YARN_FIELD_MSG);
  });

  it('refuses a repo with no lockfile', async () => {
    await refused(
      await repo({ 'package.json': '{}' }),
      'no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)',
    );
  });

  it('refuses several lockfiles, naming them', async () => {
    await refused(
      await repo({ 'package-lock.json': '{}', 'yarn.lock': '' }),
      'several lockfiles found (package-lock.json, yarn.lock); keep the one your team uses',
    );
  });

  it('refuses Bun, also when another lockfile is present', async () => {
    const msg = "Bun isn't supported in izzy-ds 0.1";
    await refused(await repo({ 'bun.lock': '' }), msg);
    await refused(await repo({ 'bun.lockb': '' }), msg);
    await refused(await repo({ 'bun.lock': '', 'package-lock.json': '{}' }), msg);
  });

  it("refuses Yarn Berry with Plug'n'Play, whether the linker is absent, pnp or the file is no YAML", async () => {
    const msg = "Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml";
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': 'enableTelemetry: false\n', 'package.json': YARN_FIELD }), msg);
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: pnp\n', 'package.json': YARN_FIELD }), msg);
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: [\n', 'package.json': YARN_FIELD }), msg);
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': '', 'package.json': YARN_FIELD }), msg);
  });

  // PR #21 review: a .yarnrc.yml that can't be read whole is named as such, never taken for Plug'n'Play
  it('refuses a .yarnrc.yml past 1 MiB, or one that links out of the repository, naming the file and why', async () => {
    const yarnrc = `nodeLinker: node-modules\n${'#'.repeat(1024 * 1024)}\n`; // test input: a valid linker, then a long comment
    await refused(await repo({ 'yarn.lock': '', '.yarnrc.yml': yarnrc, 'package.json': YARN_FIELD }), '.yarnrc.yml is larger than 1 MiB, the most izzy-ds reads of it; make it smaller');
    if (process.platform !== 'win32') {
      const outside = await repo({ 'yarnrc.yml': 'nodeLinker: node-modules\n' }); // test input: a folder outside the repository
      const root = await repo({ 'yarn.lock': '', 'package.json': YARN_FIELD });
      await symlink(path.join(outside, 'yarnrc.yml'), path.join(root, '.yarnrc.yml'));
      const err = await detectPackageManager(root).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(PackageManagerError);
      expect((err as Error).message).toMatch(/^\.yarnrc\.yml can't be read \(.+\); make it a plain file inside the repository$/);
    }
  });

  it('refuses pnpm or Yarn without an exact packageManager field of its own kind', async () => {
    const pnpmMsg = 'add "packageManager": "pnpm@<exact version>" to package.json so CI installs that exact version through Corepack';
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': '{"name":"site"}' }), pnpmMsg);
    await refused(await repo({ 'pnpm-lock.yaml': '' }), pnpmMsg);
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': '{"packageManager":"pnpm@10"}' }), pnpmMsg);
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': '{"packageManager":"pnpm@^10.0.0"}' }), pnpmMsg);
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': YARN_FIELD }), pnpmMsg);
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': 'not json' }), pnpmMsg);
    // PR #21 review: a package.json past 1 MiB is never read whole; the refusal names the size, never a missing field,
    // whatever the file holds (test input: a valid field, then padding)
    const big = (pkg: string) => `${pkg.trimEnd()}${' '.repeat(1024 * 1024)}\n`;
    const tooBig = 'package.json is larger than 1 MiB, the most izzy-ds reads of it; make it smaller';
    await refused(await repo({ 'pnpm-lock.yaml': '', 'package.json': big(PNPM_FIELD) }), tooBig);
    await refused(await repo({ 'package-lock.json': '{}', 'package.json': big('{"name":"site"}') }), tooBig);
    const yarnMsg = 'add "packageManager": "yarn@<exact version>" to package.json so CI installs that exact version through Corepack';
    await refused(await repo({ 'yarn.lock': '', 'package.json': '{}' }), yarnMsg);
  });

  it("refuses an unsafe packageDir before it looks at anything", async () => {
    const root = await repo({ 'package-lock.json': '{}' });
    for (const bad of [
      'my app', 'web/../x', '..', '../x', '/abs', 'a//b', './web', 'a/./b', '', 'web/', 'we$b', 'a\\b', '-x y',
      // a leading '-' reads as a flag; a trailing '.' is dropped on Windows; a device name opens the device there
      '-x', '--prefix', 'web.', '...', 'web./x', 'nul', 'CON', 'a/aux', 'NUL.txt', 'com1', 'lpt9.json',
    ]) {
      await refused(
        root,
        `packageDir ${bad} must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`,
        bad,
      );
    }
  });

  it('reads only under packageDir', async () => {
    const under = await repo({ 'web/package-lock.json': '{}' });
    expect(await detectPackageManager(under, 'web')).toEqual({ pm: 'npm', lockfile: 'web/package-lock.json', packageManagerField: null });
    const nested = await repo({ 'apps/web-1/pnpm-lock.yaml': '', 'apps/web-1/package.json': PNPM_FIELD });
    expect((await detectPackageManager(nested, 'apps/web-1')).lockfile).toBe('apps/web-1/pnpm-lock.yaml');
    const rootOnly = await repo({ 'package-lock.json': '{}' });
    await refused(
      rootOnly,
      'no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)',
      'web',
    );
  });

  it.skipIf(process.platform === 'win32')('refuses a packageDir whose real path differs from its spelling', async () => {
    const root = await repo({ 'real/package-lock.json': '{}' });
    await symlink('real', path.join(root, 'web'));
    await refused(root, 'packageDir web is a symlink to real; set packageDir to real', 'web');
    await mkdir(path.join(root, 'apps'));
    await symlink('../real', path.join(root, 'apps', 'site'));
    await refused(root, 'packageDir apps/site is a symlink to real; set packageDir to real', 'apps/site');
    // a link on the way, not at the end
    await symlink('real', path.join(root, 'lnk'));
    await mkdir(path.join(root, 'real', 'sub'));
    await refused(root, 'packageDir lnk/sub is a symlink to real/sub; set packageDir to real/sub', 'lnk/sub');
    // a folder whose name starts with '..' is inside the repository
    await mkdir(path.join(root, '..web'));
    await symlink('..web', path.join(root, 'dots'));
    await refused(root, 'packageDir dots is a symlink to ..web; set packageDir to ..web', 'dots');
  });

  // fix 2d (area 3, detect.ts:93): on a case-insensitive volume another letter case reaches the folder with no link on
  // the way, so the refusal names the spelling, not a symlink (skipped where the volume tells cases apart)
  it('names the spelling on disk, not a symlink, for another letter case on a case-insensitive volume', async () => {
    const root = await repo({ 'web/package-lock.json': '{}' });
    if (!existsSync(path.join(root, 'WEB'))) return; // a case-sensitive volume: nothing to test
    await refused(root, 'packageDir Web is spelled web on disk; set packageDir to web', 'Web');
  });

  it('names <packageDir>/package.json in the packageManager message', async () => {
    await refused(
      await repo({ 'web/pnpm-lock.yaml': '', 'web/package.json': '{}' }),
      'add "packageManager": "pnpm@<exact version>" to web/package.json so CI installs that exact version through Corepack',
      'web',
    );
  });

  it.skipIf(process.platform === 'win32')('refuses a packageDir that links outside the repository', async () => {
    const outside = await repo({ 'package-lock.json': '{}' });
    const root = await repo({ 'README.md': 'x' });
    await symlink(outside, path.join(root, 'web'));
    const err = await detectPackageManager(root, 'web').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PackageManagerError);
    expect((err as Error).message).toMatch(/^packageDir web is a symlink to .+, outside the repository$/);
  });

  it('keeps a root that is itself reached through a link (its own spelling is not the packageDir)', async () => {
    const real = await repo({ 'package-lock.json': '{}' });
    const holder = await repo({});
    if (process.platform === 'win32') return;
    const via = path.join(holder, 'checkout');
    await symlink(real, via);
    expect((await detectPackageManager(via)).pm).toBe('npm');
  });
});

describe('installStep', () => {
  it('is the package manager install, with its directory flag below the root', () => {
    expect(installStep('pnpm')).toEqual({ kind: 'run', command: ['pnpm', 'install'], description: 'Install the pinned dev dependencies' });
    expect(installStep('pnpm', 'web')).toEqual({ kind: 'run', command: ['pnpm', '--dir', 'web', 'install'], description: 'Install the pinned dev dependencies' });
    expect(installStep('npm', 'web').kind === 'run' && installStep('npm', 'web').command).toEqual(['npm', '--prefix', 'web', 'install']);
    expect(installStep('yarn-berry', 'a/b').kind === 'run' && installStep('yarn-berry', 'a/b').command).toEqual(['yarn', '--cwd', 'a/b', 'install']);
    expect(installStep('yarn-classic', '.').kind === 'run' && installStep('yarn-classic', '.').command).toEqual(['yarn', 'install']);
  });

  it('is always on the run allowlist', async () => {
    const compat = await loadCompat();
    for (const pm of ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as const) {
      for (const dir of ['.', 'web', 'apps/web-1']) {
        const step = installStep(pm, dir);
        if (step.kind !== 'run') throw new Error('not a run step');
        expect(() => assertRunAllowed(step.command, compat, pm, dir)).not.toThrow();
      }
    }
  });
});

describe('devDependencyStep', () => {
  const asStep = (r: ApplyStep | Conflict): Extract<ApplyStep, { kind: 'integrate' }> => {
    if (!('kind' in r) || r.kind !== 'integrate') throw new Error(`not an integrate step: ${JSON.stringify(r)}`);
    return r;
  };
  const after = (before: string, version = '0.1.0', dir?: string) => asStep(devDependencyStep(before, version, dir)).after;

  it('keeps a 4-space indent and the trailing newline, and sets the json-unset reverse', () => {
    const before = '{\n    "name": "site"\n}\n';
    const step = asStep(devDependencyStep(before, '0.1.0'));
    expect(step.path).toBe('package.json');
    expect(step.before).toBe(before);
    expect(step.after).toBe('{\n    "name": "site",\n    "devDependencies": {\n        "izzy-ds": "0.1.0"\n    }\n}\n');
    expect(step.reverse).toEqual({ kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] });
    expect(step.description).toMatch(/izzy-ds/);
  });

  it('names package.json under packageDir', () => {
    expect(asStep(devDependencyStep('{}', '0.1.0', 'web')).path).toBe('web/package.json');
    expect(asStep(devDependencyStep('{}', '0.1.0', '.')).path).toBe('package.json');
  });

  it('gives a Conflict for invalid JSON, a duplicate key or a root that is not an object', () => {
    for (const bad of ['{ nope', '', '[]', '"x"', '{"a":1,"a":2}', '﻿{}']) {
      const r = devDependencyStep(bad, '0.1.0', 'web');
      expect(r).toEqual({ path: 'web/package.json', reason: expect.any(String) });
      expect('kind' in r).toBe(false);
    }
  });

  it('gives a Conflict for izzy-ds under dependencies, or a devDependencies that is no object', () => {
    const dep = devDependencyStep('{"dependencies":{"izzy-ds":"^0.0.1"}}', '0.1.0');
    expect(dep).toEqual({ path: 'package.json', reason: expect.stringContaining('dependencies') });
    expect('kind' in dep).toBe(false);
    for (const bad of ['"x"', 'null', '[]', '1']) {
      const r = devDependencyStep(`{"devDependencies":${bad}}`, '0.1.0');
      expect('kind' in r).toBe(false);
      expect(r).toEqual({ path: 'package.json', reason: expect.stringContaining('devDependencies') });
    }
  });

  it('adds to an existing devDependencies in sorted place, or at the end when the list is not sorted', () => {
    const sorted = '{\n  "devDependencies": {\n    "eslint": "9.0.0",\n    "vitest": "5.0.0"\n  }\n}\n';
    expect(after(sorted)).toBe('{\n  "devDependencies": {\n    "eslint": "9.0.0",\n    "izzy-ds": "0.1.0",\n    "vitest": "5.0.0"\n  }\n}\n');
    const tail = '{\n  "devDependencies": {\n    "eslint": "9.0.0"\n  }\n}\n';
    expect(after(tail)).toBe('{\n  "devDependencies": {\n    "eslint": "9.0.0",\n    "izzy-ds": "0.1.0"\n  }\n}\n');
    const unsorted = '{\n  "devDependencies": {\n    "vitest": "5.0.0",\n    "eslint": "9.0.0"\n  }\n}\n';
    expect(after(unsorted)).toBe('{\n  "devDependencies": {\n    "vitest": "5.0.0",\n    "eslint": "9.0.0",\n    "izzy-ds": "0.1.0"\n  }\n}\n');
  });

  // fix 2d (area 3: three exact-semver shapes): one exact semver (package.ts), so a malformed pre-release such as 1.0.0-.
  // (test input) is no exact pin: left to the team as a conflict
  it('treats only a strict exact semver (with ^ or ~) as an izzy-ds pin it may replace', () => {
    expect('kind' in devDependencyStep('{"devDependencies":{"izzy-ds":"1.0.0-."}}', '0.1.0')).toBe(false);
    expect('kind' in devDependencyStep('{"devDependencies":{"izzy-ds":"^1.0.0-rc.1"}}', '0.1.0')).toBe(true);
  });

  it('replaces only the value when izzy-ds is already a devDependency, and is a no-op at the same version', () => {
    const old = '{\n  "devDependencies": {\n    "izzy-ds":   "0.0.9",\n    "x": 1.0\n  }\n}\n';
    expect(asStep(devDependencyStep(old, '0.1.0')).after).toBe('{\n  "devDependencies": {\n    "izzy-ds":   "0.1.0",\n    "x": 1.0\n  }\n}\n');
    const same = '{"devDependencies":{"izzy-ds":"0.1.0"}}';
    const step = asStep(devDependencyStep(same, '0.1.0'));
    expect(step.after).toBe(step.before);
  });

  it('fills an empty devDependencies and an empty document right after the brace, so the reverse gives back `{}`', () => {
    expect(after('{\n  "devDependencies": {}\n}\n')).toBe('{\n  "devDependencies": {"izzy-ds": "0.1.0"}\n}\n');
    expect(after('{}\n')).toBe('{"devDependencies": {"izzy-ds": "0.1.0"}}\n');
    expect(after('{}')).toBe('{"devDependencies": {"izzy-ds": "0.1.0"}}');
    expect(after('{\n}\n')).toBe('{\n  "devDependencies": {\n    "izzy-ds": "0.1.0"\n  }\n}\n');
  });

  it('keeps every byte outside the edited member: number spellings, integer-like key order, whitespace', () => {
    const before =
      '{\r\n\t"b": 1.0,\r\n\t"10": 1e3,\r\n\t"2": [ 1E+2 , -0.0 ],\r\n\t"big": 12345678901234567890,\r\n\t"name"  :  "site"  \r\n}';
    const out = after(before);
    expect(out).toBe(
      '{\r\n\t"b": 1.0,\r\n\t"10": 1e3,\r\n\t"2": [ 1E+2 , -0.0 ],\r\n\t"big": 12345678901234567890,\r\n\t"name"  :  "site",\r\n\t"devDependencies": {\r\n\t\t"izzy-ds": "0.1.0"\r\n\t}  \r\n}',
    );
    expect(out.startsWith(before.slice(0, before.indexOf('"site"') + 6))).toBe(true);
  });

  it('keeps a one-line file one line', () => {
    expect(after('{"name":"site","version":"1.0.0"}')).toBe('{"name":"site","version":"1.0.0","devDependencies":{"izzy-ds":"0.1.0"}}');
    expect(after('{ "name": "site" }')).toBe('{ "name": "site", "devDependencies": { "izzy-ds": "0.1.0" } }');
    expect(after('{"devDependencies":{"a":"1"}}')).toBe('{"devDependencies":{"a":"1","izzy-ds":"0.1.0"}}');
  });

  it('keeps keys that need escapes and non-ASCII text exactly as spelled', () => {
    const before = '{\n  "n\\u00e4me": "caf\\u00e9 \\"x\\"",\n  "scripts": { "a": "b" }\n}\n';
    const out = after(before);
    expect(out.startsWith(before.slice(0, before.lastIndexOf('}\n')).replace(/\n$/, ''))).toBe(true);
    expect(JSON.parse(out)).toEqual({ ...(JSON.parse(before) as object), devDependencies: { 'izzy-ds': '0.1.0' } });
  });

  it('is exactly undone by its own reverse when it added only the key', () => {
    for (const before of [
      '{\n  "name": "site",\n  "devDependencies": {\n    "eslint": "9.0.0"\n  }\n}\n',
      '{\n    "devDependencies": {\n        "a": "1",\n        "z": "2"\n    }\n}\n',
      '{"devDependencies":{"a":"1"}}',
    ]) {
      const step = asStep(devDependencyStep(before, '0.1.0'));
      expect(applyReversal(step.after, step.reverse!)).toBe(before);
    }
  });

  it('records devDependencies as created when it makes it, and its reverse takes it out again, byte for byte', () => {
    const step = asStep(devDependencyStep('{\n  "name": "site"\n}\n', '0.1.0'));
    expect(step.reverse).toEqual({ kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] });
    for (const before of [
      '{\n  "name": "site"\n}\n',
      '{\r\n\t"name": "site",\r\n\t"b": 1.0\r\n}\r\n',
      '{"name":"site"}',
      '{"name":"site"}\n',
      '{ "name": "site" }',
      '{}',
      '{}\n',
      '{\n}\n',
      '{ }',
    ]) {
      const s = asStep(devDependencyStep(before, '0.1.0'));
      expect(JSON.parse(s.after)).toEqual({ ...(JSON.parse(before) as object), devDependencies: { 'izzy-ds': '0.1.0' } });
      expect(applyReversal(s.after, s.reverse!)).toBe(before);
    }
  });

  it("an existing devDependencies is the team's: its reverse keeps it, byte for byte, even when it empties", () => {
    for (const before of [
      '{\n  "devDependencies": {}\n}\n',
      '{\n  "devDependencies": {\n  }\n}\n',
      '{ "devDependencies": { } }',
      '{\n  "devDependencies": {\n    "eslint": "9.0.0"\n  }\n}\n',
    ]) {
      const s = asStep(devDependencyStep(before, '0.1.0'));
      expect(s.reverse).toEqual({ kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [] });
      expect(JSON.parse(s.after)).toEqual({ devDependencies: { ...(JSON.parse(before) as { devDependencies: object }).devDependencies, 'izzy-ds': '0.1.0' } });
      expect(applyReversal(s.after, s.reverse!)).toBe(before);
    }
  });

  it('writes a member into an empty object with its own inside kept after it', () => {
    expect(after('{\n  "devDependencies": {\n  }\n}\n')).toBe('{\n  "devDependencies": {\n    "izzy-ds": "0.1.0"\n  }\n}\n');
    expect(after('{ "devDependencies": { } }')).toBe('{ "devDependencies": { "izzy-ds": "0.1.0" } }');
  });

  it('keeps a one-line file with a trailing newline one line', () => {
    expect(after('{"name":"site"}\n')).toBe('{"name":"site","devDependencies":{"izzy-ds":"0.1.0"}}\n');
    expect(after('{"name":"site","devDependencies":{}}\n')).toBe('{"name":"site","devDependencies":{"izzy-ds":"0.1.0"}}\n');
  });

  it('gives a Conflict, overwriting nothing, when izzy-ds is already there as anything but a plain exact version', () => {
    for (const value of ['"file:../izzy-ds"', '"link:../izzy-ds"', '"workspace:*"', '">=0.1.0"', '"0.1"', '"latest"', '"v0.1.0"', '"=0.1.0"', '"npm:izzy-ds@0.1.0"', '1', 'null', '{}']) {
      const r = devDependencyStep(`{"devDependencies":{"izzy-ds":${value}}}`, '0.1.0', 'web');
      expect('kind' in r).toBe(false);
      expect(r).toEqual({ path: 'web/package.json', reason: expect.stringContaining('izzy-ds') });
    }
  });

  it('replaces a plain registry semver (exact, ^ or ~) with the pin, naming old and new; its reverse is json-unset', () => {
    for (const old of ['0.0.9', '^0.0.9', '~0.0.9', '^0.1.0', '0.1.0-rc.1', '^1.2.3-beta.2+build.5']) {
      const before = `{\n  "devDependencies": {\n    "izzy-ds": "${old}"\n  }\n}\n`;
      const s = asStep(devDependencyStep(before, '0.1.0'));
      expect(s.after).toBe('{\n  "devDependencies": {\n    "izzy-ds": "0.1.0"\n  }\n}\n');
      expect(s.description).toContain(old);
      expect(s.description).toContain('0.1.0');
      expect(s.reverse).toEqual({ kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [] });
    }
  });

  it('init then remove gives package.json back byte for byte', () => {
    for (const before of [
      '{\n  "name": "site",\n  "devDependencies": {\n    "eslint": "9.0.0",\n    "vitest": "5.0.0"\n  }\n}\n',
      '{\n    "name": "site",\n    "scripts": { "a": "b" }\n}\n',
      '{"name":"site","devDependencies":{"z":"1"}}\n',
    ]) {
      const s = asStep(devDependencyStep(before, '0.1.0'));
      expect(applyReversal(s.after, s.reverse!)).toBe(before);
    }
  });
});

describe('json-unset with created containers (applyReversal)', () => {
  it('takes out a created container it empties, and keeps one the team had', () => {
    const text = '{\n  "a": 1,\n  "devDependencies": {\n    "izzy-ds": "0.1.0"\n  }\n}\n';
    const unset = { kind: 'json-unset' as const, pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0' };
    expect(applyReversal(text, { ...unset, created: [['devDependencies']] })).toBe('{\n  "a": 1\n}\n');
    expect(applyReversal(text, { ...unset, created: [] })).toBe('{\n  "a": 1,\n  "devDependencies": {\n  }\n}\n');
    // an older journal, with no created list: as before, the key goes and the container stays, emptied
    expect(applyReversal(text, unset)).toBe('{\n  "a": 1,\n  "devDependencies": {}\n}\n');
  });

  it('keeps a created container the team has since added to', () => {
    const text = '{\n  "devDependencies": {\n    "izzy-ds": "0.1.0",\n    "eslint": "9.0.0"\n  }\n}\n';
    expect(applyReversal(text, { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] })).toBe(
      '{\n  "devDependencies": {\n    "eslint": "9.0.0"\n  }\n}\n',
    );
  });

  it('is accepted in a plan file and a journal edit', () => {
    const r = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] };
    expect(reversalSchema.parse(r)).toEqual(r);
    expect(() => reversalSchema.parse({ ...r, created: [[]] })).toThrow();
  });
});

describe('gitignoreStep', () => {
  const BLOCK = '.izzy-ds/plan.json\n.izzy-ds/plan.diff\n.izzy-ds/staging/\n.izzy-ds/.izzy-tmp-*\n**/.izzy-ds/cache/';

  it('is a managed block on .gitignore whose text is exactly the state paths', () => {
    expect(gitignoreStep()).toEqual({ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-state', block: BLOCK });
    expect(gitignoreBlock()).toBe(BLOCK);
  });

  it("uses Task 2's regenerated-block marker and renders as a valid block", () => {
    expect(STATE_IGNORE_MARKER).toBe('izzy-ds-state');
    expect(REGENERATED_KIT_BLOCKS).toContainEqual({ path: '.gitignore', marker: STATE_IGNORE_MARKER });
    expect(blockTextProblem(gitignoreBlock(), '.gitignore')).toBeNull();
    expect(upsertBlock('node_modules/\n', '.gitignore', STATE_IGNORE_MARKER, gitignoreBlock())).toContain(`${BLOCK}\n`);
  });
});

describe('impeccableInstall', () => {
  it('runs the pinned installer with the providers sorted, whatever order the agents come in', async () => {
    const compat = await loadCompat();
    const { step } = impeccableInstall(compat, ['codex', 'claude-code']);
    expect(step.kind).toBe('run');
    expect(step).toMatchObject({
      kind: 'run',
      command: ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude,codex', '--scope=project'],
    });
    const again = impeccableInstall(compat, ['claude-code', 'codex', 'claude-code']);
    expect(again.step).toEqual(step);
    const all = impeccableInstall(compat, ['cursor', 'codex', 'claude-code']);
    expect(all.step.kind === 'run' && all.step.command[4]).toBe('--providers=claude,codex,cursor');
  });

  it("is always a command Task 3's allowlist accepts", async () => {
    const compat = await loadCompat();
    for (const agents of [['claude-code'], ['codex'], ['cursor'], ['cursor', 'codex'], ['claude-code', 'codex', 'cursor']] as const) {
      const { step } = impeccableInstall(compat, [...agents]);
      if (step.kind !== 'run') throw new Error('not a run step');
      expect(() => assertRunAllowed(step.command, compat, null, '.')).not.toThrow();
    }
  });

  it('lists the hooks it installs, impeccable-owned, as the real installer wrote them', async () => {
    const compat = await loadCompat();
    const { hooks } = impeccableInstall(compat, ['codex', 'claude-code']);
    const claude = '[ ! -f "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" ] || "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" hook';
    const codex = '[ ! -f ".agents/skills/impeccable/scripts/impeccable" ] || ".agents/skills/impeccable/scripts/impeccable" hook';
    expect(hooks).toHaveLength(5);
    expect(hooks.every((h) => h.owner === 'impeccable')).toBe(true);
    expect(hooks).toEqual(
      expect.arrayContaining([
        { agent: 'claude-code', owner: 'impeccable', file: '.claude/settings.local.json', event: 'SessionStart', matcher: null, command: claude, timeout: 5 },
        { agent: 'claude-code', owner: 'impeccable', file: '.claude/settings.local.json', event: 'PostToolUse', matcher: 'Edit|Write', command: claude, timeout: 5 },
        { agent: 'claude-code', owner: 'impeccable', file: '.claude/settings.local.json', event: 'Stop', matcher: null, command: claude, timeout: 30 },
        { agent: 'codex', owner: 'impeccable', file: '.codex/hooks.json', event: 'PostToolUse', matcher: 'Edit|Write|apply_patch', command: codex, timeout: 5 },
        { agent: 'codex', owner: 'impeccable', file: '.codex/hooks.json', event: 'Stop', matcher: null, command: codex, timeout: 30 },
      ]),
    );
  });

  it("lists Cursor's hook as the real installer wrote it (postToolUse on ^Write$)", async () => {
    const compat = await loadCompat();
    const { hooks } = impeccableInstall(compat, ['cursor']);
    expect(hooks).toEqual([
      {
        agent: 'cursor',
        owner: 'impeccable',
        file: '.cursor/hooks.json',
        event: 'postToolUse',
        matcher: '^Write$',
        command: '[ ! -f ".cursor/skills/impeccable/scripts/impeccable" ] || ".cursor/skills/impeccable/scripts/impeccable" hook-before-edit',
        timeout: 5,
      },
    ]);
  });

  it('lists no hooks for an agent that is not installed', async () => {
    const compat = await loadCompat();
    expect(impeccableInstall(compat, ['codex']).hooks.map((h) => h.agent)).toEqual(['codex', 'codex']);
  });

  it('refuses an empty agent list, which has no providers to install', async () => {
    const compat = await loadCompat();
    expect(() => impeccableInstall(compat, [])).toThrow(/at least one agent/);
  });

  it('has a hook table for the version compat.json pins, so a compat bump forces a table update', async () => {
    const compat = await loadCompat();
    const release = IMPECCABLE_RELEASES[compat.tools.impeccable!];
    expect(release).toBeDefined();
    expect(release!.version).toBe(compat.tools.impeccable);
    expect(release!.providers).toEqual({ 'claude-code': 'claude', codex: 'codex', cursor: 'cursor' });
    expect(release!.source).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('throws when compat pins a version with no hook table', async () => {
    const compat = await loadCompat();
    const bumped: Compat = { ...compat, tools: { ...compat.tools, impeccable: '9.9.9' } };
    expect(() => impeccableInstall(bumped, ['codex'])).toThrow('no impeccable hook table for 9.9.9');
    const none: Compat = { ...compat, tools: Object.fromEntries(Object.entries(compat.tools).filter(([k]) => k !== 'impeccable')) };
    expect(() => impeccableInstall(none, ['codex'])).toThrow(/impeccable/);
    const proto: Compat = { ...compat, tools: { ...compat.tools, impeccable: '__proto__' } };
    expect(() => impeccableInstall(proto, ['codex'])).toThrow('no impeccable hook table for __proto__');
  });
});

describe('installedImpeccableVersion', () => {
  it('fix 2d: reads only a strict exact semver (a malformed pre-release is no version)', async () => {
    const root = await repo({ '.claude/skills/impeccable/SKILL.md': '---\nname: impeccable\nversion: 4.7.0-.\n---\nbody\n' }); // test input
    expect(await installedImpeccableVersion(root)).toBeNull();
  });
  it('reads the version from the Claude Code install', async () => {
    const root = await repo({ '.claude/skills/impeccable/SKILL.md': '---\nname: impeccable\nversion: 4.7.0\n---\nbody\n' });
    expect(await installedImpeccableVersion(root)).toBe('4.7.0');
  });

  it('reads it from a Codex-only repo, where the version sits under metadata', async () => {
    const top = await repo({ '.agents/skills/impeccable/SKILL.md': '---\nname: impeccable\nversion: "4.7.0"\n---\n' });
    expect(await installedImpeccableVersion(top)).toBe('4.7.0');
    const nested = await repo({ '.agents/skills/impeccable/SKILL.md': '---\nname: impeccable\nmetadata:\n  version: 4.7.0\n---\n' });
    expect(await installedImpeccableVersion(nested)).toBe('4.7.0');
  });

  it('reads it from a Cursor-only repo', async () => {
    const root = await repo({ '.cursor/skills/impeccable/SKILL.md': "---\nversion: '4.7.0'\n---\n" });
    expect(await installedImpeccableVersion(root)).toBe('4.7.0');
  });

  it('takes the first existing of the three, in the order claude-code, codex, cursor', async () => {
    const root = await repo({
      '.cursor/skills/impeccable/SKILL.md': '---\nversion: 3.0.0\n---\n',
      '.agents/skills/impeccable/SKILL.md': '---\nversion: 2.0.0\n---\n',
    });
    expect(await installedImpeccableVersion(root)).toBe('2.0.0');
  });

  it('is null when none exists, or none has a version in its frontmatter', async () => {
    expect(await installedImpeccableVersion(await repo({ 'README.md': 'x' }))).toBeNull();
    expect(await installedImpeccableVersion(await repo({ '.claude/skills/impeccable/SKILL.md': '---\nname: impeccable\n---\nversion: 9.9.9\n' }))).toBeNull();
    expect(await installedImpeccableVersion(await repo({ '.claude/skills/impeccable/SKILL.md': 'version: 9.9.9\n' }))).toBeNull();
  });

  it('returns only a version-shaped value, never text a later report would print as it is', async () => {
    const at = (v: string) => repo({ '.claude/skills/impeccable/SKILL.md': `---\nversion: ${v}\n---\n` });
    for (const bad of ['"\\u001b[2J4.7.0"', '4.7', 'latest', '"4.7.0 "', `"${'1'.repeat(10_000)}.0.0"`, '"4.7.0\\n"', 'v4.7.0']) {
      expect(await installedImpeccableVersion(await at(bad))).toBeNull();
    }
    expect(await installedImpeccableVersion(await at('4.11.1'))).toBe('4.11.1');
    expect(await installedImpeccableVersion(await at('4.12.0-beta.1'))).toBe('4.12.0-beta.1');
    expect(await installedImpeccableVersion(await at('4.12.0+build.7'))).toBe('4.12.0+build.7');
  });

  it('reads only the head of SKILL.md, so a huge file is no problem', async () => {
    const root = await repo({ '.claude/skills/impeccable/SKILL.md': '---\nversion: 4.7.0\n---\n' });
    // sparse: 600 MB on paper, more than a JavaScript string can hold, so reading it whole throws
    await truncate(path.join(root, '.claude/skills/impeccable/SKILL.md'), 600 * 1024 * 1024);
    expect(await installedImpeccableVersion(root)).toBe('4.7.0');
  });
});

describe('readTextHeadSafe', () => {
  it('reads at most the given number of bytes, dropping a character cut at the end', async () => {
    const root = await repo({ 'a.txt': 'abcédef' }); // é is two bytes in UTF-8
    expect(await readTextHeadSafe(root, 'a.txt', 4)).toBe('abc');
    expect(await readTextHeadSafe(root, 'a.txt', 5)).toBe('abcé');
    expect(await readTextHeadSafe(root, 'a.txt', 1000)).toBe('abcédef');
  });

  it('refuses what readTextSafe refuses: a path leaving the root, a directory', async () => {
    const root = await repo({ 'd/x': '' });
    await expect(readTextHeadSafe(root, '../x', 10)).rejects.toThrow();
    await expect(readTextHeadSafe(root, 'd', 10)).rejects.toThrow(/directory/);
  });
});
