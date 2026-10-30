// izzy-ds trusts node_modules as the package manager installed it, as the project's own build does, but never a tool
// whose files are committed to git: that is how a pull request could plant code (PR #13 re-review P1). Every package,
// payload and repo below is a test input; a payload that runs writes its marker.
import * as childProcess from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installedVersion } from '../../../src/adapters/web/packages.js';
import { importFromProject, resolveFromProject, ToolRefusedError, toolPackage } from '../../../src/adapters/web/tools.js';
import { simulateDubiousOwnership } from '../../helpers/git-ownership.js';

vi.mock(import('node:child_process'), { spy: true });

let dir: string;
let marker: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-tool-trust-')));
  marker = path.join(dir, 'payload-ran');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const write = async (file: string, body: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
};
const git = (...args: string[]) => childProcess.execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
// A stylelint package claiming the pinned version, whose own exports is a payload.
const plantStylelint = async (pkgDir: string) => {
  await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './payload.mjs' }));
  await write(path.join(pkgDir, 'payload.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default {};\n`);
};
const installStylelint = async (pkgDir: string) => {
  await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './lib/index.mjs' }));
  await write(path.join(pkgDir, 'lib/index.mjs'), 'export const installed = true;\n');
};
const committed =
  "stylelint has files committed to git under node_modules; izzy-ds doesn't run tools from the repository's own content — remove them from the index and reinstall";

describe('a tool whose files are committed to git', () => {
  it('is refused before it is loaded or version-checked, and its payload never runs', async () => {
    git('init', '-q');
    await plantStylelint(path.join(dir, 'node_modules/stylelint'));
    git('add', '-f', 'node_modules/stylelint');
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toBe(committed);
    expect(() => resolveFromProject(dir, 'stylelint')).toThrow(committed);
    await expect(toolPackage(dir, 'stylelint')).rejects.toThrow(committed);
    await expect(installedVersion(dir, 'stylelint')).rejects.toThrow(/committed to git/);
    expect(existsSync(marker)).toBe(false);
  });

  it('is refused when the committed files sit in the package manager store a link leads to', async () => {
    git('init', '-q');
    const store = path.join(dir, 'node_modules/.pnpm/stylelint@17.16.0/node_modules/stylelint'); // pnpm's layout
    await plantStylelint(store);
    git('add', '-f', 'node_modules/.pnpm');
    await symlink('.pnpm/stylelint@17.16.0/node_modules/stylelint', path.join(dir, 'node_modules/stylelint'), 'dir'); // untracked, as pnpm makes it
    await expect(importFromProject(dir, 'stylelint')).rejects.toThrow(committed);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('a tool the package manager installed', () => {
  it('loads from an untracked install in a git repo, listing what git tracks once per run', async () => {
    git('init', '-q');
    await write(path.join(dir, '.gitignore'), 'node_modules/\n');
    git('add', '.gitignore');
    await installStylelint(path.join(dir, 'node_modules/stylelint'));
    // one listing of every tracked path, from the work tree's top (a second, recursive one only where there are
    // submodules), serves the package check and the trust-boundary hook; later lookups ask git nothing
    const calls = () => vi.mocked(childProcess.execFileSync).mock.calls.filter(([cmd, args]) => cmd === 'git' && (args as string[] | undefined)?.includes('ls-files')).length;
    const before = calls();
    expect(await installedVersion(dir, 'stylelint')).toBe('17.16.0');
    const listing = calls() - before;
    expect(listing).toBe(1);
    expect(resolveFromProject(dir, 'stylelint')).toBe(path.join(dir, 'node_modules/stylelint/lib/index.mjs'));
    expect((await importFromProject<{ installed: boolean }>(dir, 'stylelint')).installed).toBe(true);
    expect(calls() - before).toBe(listing);
  });

  it('loads in a directory that is no git work tree (the check is skipped there)', async () => {
    await installStylelint(path.join(dir, 'node_modules/stylelint'));
    expect(await installedVersion(dir, 'stylelint')).toBe('17.16.0');
    expect((await importFromProject<{ installed: boolean }>(dir, 'stylelint')).installed).toBe(true);
  });

  it('loads beside a .git folder git says holds no repository', async () => {
    await mkdir(path.join(dir, '.git'));
    await installStylelint(path.join(dir, 'node_modules/stylelint'));
    expect((await importFromProject<{ installed: boolean }>(dir, 'stylelint')).installed).toBe(true);
  });
});

// git refusing a repo it doesn't consider the user's (dubious ownership; git's own test switch, with the machine's git
// config set aside, stands in for a checkout another user owns) fails closed, once per repo, with what to do.
describe('a repo git refuses to read', () => {
  const refusal = (root: string) =>
    `git refuses to read this repository (it is owned by another user); izzy-ds needs git to check that no tool is committed under node_modules — if this checkout is yours, run: git config --global --add safe.directory ${root}`;
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it('refuses every tool with one actionable error, asking git once for the repo, never overriding its check', async () => {
    git('init', '-q');
    await installStylelint(path.join(dir, 'node_modules/stylelint'));
    await write(path.join(dir, 'node_modules/impeccable/package.json'), JSON.stringify({ name: 'impeccable', version: '4.7.0' }));
    restore = simulateDubiousOwnership();
    const gitCalls = () => vi.mocked(childProcess.execFileSync).mock.calls.filter(([cmd]) => cmd === 'git').map(([, args]) => args as string[]);
    const before = gitCalls().length;
    await expect(importFromProject(dir, 'stylelint')).rejects.toThrow(refusal(dir));
    await expect(installedVersion(dir, 'impeccable')).rejects.toThrow(refusal(dir));
    expect(() => resolveFromProject(dir, 'stylelint')).toThrow(refusal(dir));
    const asked = gitCalls().slice(before);
    expect(asked).toHaveLength(1);
    expect(asked.flat().some((a) => a.includes('safe.directory'))).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });
});

// On a case-insensitive disk (macOS, Windows) the index can name a package's files in another case, or another
// Unicode normalisation, than the folder that holds them; `git ls-files -- :(literal)…` then lists nothing.
describe('a tool whose committed index paths differ in case from its folder', () => {
  // U+017F (long s): APFS checks node_module\u017f/… out into node_modules/; git's icase doesn't fold it
  it.each([['NODE_MODULES/stylelint/lib/index.mjs'], ['node_modules/StyleLint/lib/index.mjs'], ['node_module\u017f/stylelint/lib/index.mjs']])(
    'refuses it when the index holds %s, before any version check or load, and its payload never runs',
    async (indexed) => {
      git('init', '-q');
      git('config', 'core.ignorecase', 'true');
      await write(path.join(dir, 'node_modules/stylelint/package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './lib/index.mjs' }));
      await write(path.join(dir, 'node_modules/stylelint/lib/index.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`);
      const blob = childProcess.execFileSync('git', ['hash-object', '-w', 'node_modules/stylelint/lib/index.mjs'], { cwd: dir, encoding: 'utf8' }).trim();
      git('update-index', '--add', '--cacheinfo', `100644,${blob},${indexed}`);
      await expect(toolPackage(dir, 'stylelint')).rejects.toThrow(committed);
      await expect(installedVersion(dir, 'stylelint')).rejects.toThrow(/committed to git/);
      expect(() => resolveFromProject(dir, 'stylelint')).toThrow(committed);
      await expect(importFromProject(dir, 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
      expect(existsSync(marker)).toBe(false);
    },
  );
});

// git lists paths relative to the folder it runs in and compares that folder's part of an index path exactly, so run in
// a root below the top level it would miss `APP/node_modules/…`, which a case-insensitive disk checks out into `app/`.
describe('a tool in an izzy-ds root below the git top level', () => {
  it("is refused when the index names its files under the root's folder in another case, and its payload never runs", async () => {
    git('init', '-q');
    git('config', 'core.ignorecase', 'true');
    const root = path.join(dir, 'app');
    await write(path.join(root, '.izzy-ds/config.json'), '{}\n'); // test input: the izzy-ds root, below the top level
    await write(path.join(root, 'node_modules/stylelint/package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './lib/index.mjs' }));
    await write(path.join(root, 'node_modules/stylelint/lib/index.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`);
    const blob = childProcess.execFileSync('git', ['hash-object', '-w', 'app/node_modules/stylelint/lib/index.mjs'], { cwd: dir, encoding: 'utf8' }).trim();
    git('update-index', '--add', '--cacheinfo', `100644,${blob},APP/node_modules/stylelint/lib/index.mjs`);
    await expect(toolPackage(root, 'stylelint')).rejects.toThrow(committed);
    expect(() => resolveFromProject(root, 'stylelint')).toThrow(committed);
    await expect(importFromProject(root, 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    expect(existsSync(marker)).toBe(false);
  });
});
