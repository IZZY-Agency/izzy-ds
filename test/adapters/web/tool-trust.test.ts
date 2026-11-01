// izzy-ds trusts node_modules as the package manager installed it, as the project's own build does, but never a tool
// whose files are committed to git: that is how a pull request could plant code (PR #13 re-review P1). Every package,
// payload and repo below is a test input; a payload that runs writes its marker.
import * as childProcess from 'node:child_process';
import { chmodSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertTrustedExecutable, installedVersion, locatePackage, PackageCommitted, PackageReadRefused } from '../../../src/adapters/web/packages.js';
import { importFromProject, resolveFromProject, ToolRefusedError, toolPackage } from '../../../src/adapters/web/tools.js';
import { simulateDubiousOwnership } from '../../helpers/git-ownership.js';
import { tempDir } from '../../helpers/temp.js';

vi.mock(import('node:child_process'), { spy: true });
// The kit spawns git by the absolute path findGit resolves (PR #15); this file's own setup runs a bare `git`
const kitGit = (cmd: unknown) => typeof cmd === 'string' && path.isAbsolute(cmd) && path.basename(cmd) === (process.platform === 'win32' ? 'git.exe' : 'git');

let dir: string;
let marker: string;
beforeEach(async () => {
  dir = await realpath(tempDir('izzy-tool-trust-'));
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
// The refusal: the committed folder, repo-relative, then why, then the way out: untrack it, then delete it and reinstall
// (untracking leaves the committed bytes on disk: PR #15, Plan 3 round 5 row 5, X7).
const committedIn = (folder: string) =>
  `izzy-ds won't load stylelint: ${folder} is committed to git (code there could run while checks run); untrack it with git rm -r --cached ':(top)${folder}', then delete ${folder} and reinstall your dependencies`;
const committed = committedIn('node_modules/stylelint');
// The command a refusal names (after "untrack it with ", before "[ (in <top>)], then delete"), run in `cwd`; returns what
// git still tracks there afterwards.
const wayOut = (message: string): string => /untrack it with (.+?)(?: \(in [^)]+\))?, then delete /.exec(message)![1]!;
const followWayOut = (message: string, cwd: string): string => {
  childProcess.execFileSync('sh', ['-c', wayOut(message)], { cwd, stdio: 'ignore' });
  return childProcess.execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8' });
};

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
    // the version lookup (web:compat) says the same: no absolute path, the reason after a separator
    const lookup = await installedVersion(dir, 'stylelint').catch((e: unknown) => e);
    expect((lookup as Error).message).toBe(committed);
    expect((lookup as Error).message).not.toContain(dir);
    expect(existsSync(marker)).toBe(false);
  });

  // PR #15, Plan 3 round 5 row 5 (X7): `git rm --cached` takes the files out of the index but leaves the pull request's
  // bytes where they were, untracked, where they count as installed. So the way out names deleting them too.
  it('names deleting the folder and reinstalling, since untracking leaves the committed bytes on disk (X7)', async () => {
    git('init', '-q');
    await plantStylelint(path.join(dir, 'node_modules/stylelint'));
    git('add', '-f', 'node_modules/stylelint');
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/; untrack it with .+, then delete node_modules\/stylelint and reinstall your dependencies$/);
    expect(followWayOut((err as Error).message, dir)).toBe('');
    expect(existsSync(path.join(dir, 'node_modules/stylelint/package.json'))).toBe(true); // still the committed bytes
  });

  it('is refused when the committed files sit in the package manager store a link leads to', async () => {
    git('init', '-q');
    const store = path.join(dir, 'node_modules/.pnpm/stylelint@17.16.0/node_modules/stylelint'); // pnpm's layout
    await plantStylelint(store);
    git('add', '-f', 'node_modules/.pnpm');
    await symlink('.pnpm/stylelint@17.16.0/node_modules/stylelint', path.join(dir, 'node_modules/stylelint'), 'dir'); // untracked, as pnpm makes it
    await expect(importFromProject(dir, 'stylelint')).rejects.toThrow(committedIn('node_modules/.pnpm'));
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
    const calls = () => vi.mocked(childProcess.execFileSync).mock.calls.filter(([cmd, args]) => kitGit(cmd) && (args as string[] | undefined)?.includes('ls-files')).length;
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
    const gitCalls = () => vi.mocked(childProcess.execFileSync).mock.calls.filter(([cmd]) => kitGit(cmd)).map(([, args]) => args as string[]);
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
  it.each([
    ['NODE_MODULES/stylelint/lib/index.mjs', 'NODE_MODULES/stylelint'],
    ['node_modules/StyleLint/lib/index.mjs', 'node_modules/StyleLint'],
    ['node_module\u017f/stylelint/lib/index.mjs', 'node_module\u017f/stylelint'],
  ])(
    'refuses it when the index holds %s, before any version check or load, and its payload never runs; the way out it names works',
    async (indexed, folder) => {
      const committed = committedIn(folder);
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
      expect(followWayOut(committed, dir)).toBe('');
    },
  );
});

// git lists paths relative to the folder it runs in and compares that folder's part of an index path exactly, so run in
// a root below the top level it would miss `APP/node_modules/…`, which a case-insensitive disk checks out into `app/`.
describe('a tool in an izzy-ds root below the git top level', () => {
  it("is refused when the index names its files under the root's folder in another case, and its payload never runs; the way out works", async () => {
    // the izzy-ds root is below the top: the way out names the top to run it in, and the folder absolutely
    const top = realpathSync.native(dir);
    const folder = path.join(top, 'APP/node_modules/stylelint');
    const committed =
      `izzy-ds won't load stylelint: ${folder} is committed to git (code there could run while checks run); untrack it with git rm -r --cached ':(top)APP/node_modules/stylelint' ` +
      `(in ${top}), then delete ${folder} and reinstall your dependencies`;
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
    expect(followWayOut(committed, root)).toBe(''); // run in the root below the top: `:(top)` still names it
  });
});

// Node's resolution walks every folder above the importer, so the whole git work tree is the repository: the package
// and executable checks hold what git tracks above an izzy-ds root to the same boundary as below it.
describe('the work tree above an izzy-ds root', () => {
  const app = () => path.join(dir, 'app');
  beforeEach(async () => {
    git('init', '-q');
    await write(path.join(dir, 'app/.izzy-ds/config.json'), '{}\n'); // test input: the izzy-ds root, below the top level
  });

  it('refuses a package committed in node_modules above the root, when a lookup reaches it', async () => {
    await plantStylelint(path.join(dir, 'node_modules/stylelint'));
    git('add', '-f', 'node_modules/stylelint');
    // a bound that reaches above the root (the default one refuses a hoisted tool's package.json before this check)
    const bound = { root: dir, allowed: () => true, readRoots: [dir], trackedIn: app() };
    expect(() => locatePackage(app(), 'stylelint', bound)).toThrow(PackageCommitted);
  });

  it('refuses an executable committed in node_modules above the root, and one outside node_modules there', async () => {
    const pkgDir = path.join(dir, 'node_modules/@impeccable/cli-test');
    await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@impeccable/cli-test', version: '0.0.1' }));
    await write(path.join(pkgDir, 'bin/impeccable'), '#!/bin/sh\n'); // test input: a stand-in binary
    git('add', '-f', 'node_modules/@impeccable');
    expect(() => assertTrustedExecutable(path.join(pkgDir, 'bin/impeccable'), pkgDir, app())).toThrow(/node_modules\/@impeccable\/cli-test is committed to git/);
    const tools = path.join(dir, 'tools/native');
    await write(path.join(tools, 'bin/impeccable'), '#!/bin/sh\n'); // test input
    expect(() => assertTrustedExecutable(path.join(tools, 'bin/impeccable'), tools, app())).toThrow(PackageReadRefused);
  });
});

// git before 2.36.0 refuses `ls-files --stage --recurse-submodules`. Test input: a `git` on PATH answering as git 2.35.1
// would, handing every other call to the real one, in a repo with a submodule.
describe.skipIf(process.platform === 'win32')('a git too old to list submodule files', () => {
  let stub: string | undefined;
  const saved = process.env.PATH;
  afterEach(() => {
    process.env.PATH = saved;
    if (stub !== undefined) rmSync(stub, { recursive: true, force: true });
    stub = undefined;
  });

  it('refuses the tool with what git izzy-ds needs and which it found', async () => {
    const hermetic = (cwd: string, ...args: string[]) =>
      childProcess.execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore' });
    const sub = path.join(dir, 'sub-source');
    await write(path.join(sub, 'b.txt'), 'test input\n');
    hermetic(sub, 'init', '-q');
    hermetic(sub, 'add', '.');
    hermetic(sub, 'commit', '-q', '-m', 'test input');
    const root = path.join(dir, 'repo');
    await write(path.join(root, '.gitignore'), 'node_modules/\n');
    hermetic(root, 'init', '-q');
    hermetic(root, 'submodule', 'add', '-q', sub, 'vendor');
    await installStylelint(path.join(root, 'node_modules/stylelint'));
    const realGit = childProcess.execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    stub = tempDir('git-stub-', dir);
    writeFileSync(
      path.join(stub, 'git'),
      `#!/bin/sh\ncase " $* " in\n  *" --recurse-submodules "*) echo 'fatal: ls-files --recurse-submodules unsupported mode' >&2; exit 128;;\n  *" --version "*) echo 'git version 2.35.1'; exit 0;;\nesac\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(path.join(stub, 'git'), 0o755);
    process.env.PATH = `${stub}${path.delimiter}${saved ?? ''}`;
    const err = await importFromProject(root, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('izzy-ds needs git \u2265 2.36.0 to list submodule files (found 2.35.1)');
  });
});

// A .gitmodules without a submodule's entry (a pull request can commit one) leaves its checkout on disk while git no
// longer recurses into it. izzy-ds lists it through its own .git, so what it commits is refused, an executable before
// it is ever spawned.
describe.skipIf(process.platform === 'win32')('a submodule git no longer recurses into', () => {
  it('refuses an executable it commits at web/node_modules/.bin/x, and the executable never runs', async () => {
    const hermetic = (cwd: string, ...args: string[]) =>
      childProcess.execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore' });
    const sub = path.join(dir, 'sub-source');
    await write(path.join(sub, 'node_modules/.bin/x'), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`); // test input: the payload
    chmodSync(path.join(sub, 'node_modules/.bin/x'), 0o755);
    hermetic(sub, 'init', '-q');
    hermetic(sub, 'add', '-f', '.');
    hermetic(sub, 'commit', '-q', '-m', 'test input');
    const root = path.join(dir, 'repo');
    await write(path.join(root, '.izzy-ds/config.json'), '{}\n'); // test input: the izzy-ds root
    hermetic(root, 'init', '-q');
    hermetic(root, 'submodule', 'add', '-q', sub, 'web');
    hermetic(root, 'config', '-f', '.gitmodules', '--remove-section', 'submodule.web');
    hermetic(root, 'add', '.gitmodules');
    const bin = path.join(root, 'web/node_modules/.bin/x');
    let err: unknown;
    try {
      assertTrustedExecutable(bin, path.dirname(bin), root); // the gate before izzy-ds spawns an executable
      childProcess.execFileSync(bin);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PackageReadRefused);
    expect((err as PackageReadRefused).reason).toBe(
      "web/node_modules/.bin is committed to git (code there could run while checks run); untrack it with git -C web rm -r --cached node_modules/.bin, then delete web/node_modules/.bin and reinstall your dependencies",
    );
    expect(existsSync(marker)).toBe(false);
    followWayOut((err as PackageReadRefused).reason!, root); // it works, from the top
    expect(childProcess.execFileSync('git', ['ls-files'], { cwd: path.join(root, 'web'), encoding: 'utf8' })).toBe('');
  });
});
