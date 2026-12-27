// Issue #272: a home's build listed files that the next commit doesn't hold as the plain files a release takes (a file in a
// submodule, a symbolic link or an executable file in git's index), and only `sync` found out, at the consumer, after the
// tag. The build refuses each now. Real git throughout; every repository, file and config below is a test input.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshnessCheck } from '../../src/build/freshness.js';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, releaseEntryProblem } from '../../src/lifecycle/home/artifact.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { runPrinted as runInShell } from './helpers/printed-shell.js';

const HOME_URL = 'vendor/home';
const TAG = 'izzy-ds-home@0.1.0';
const PRODUCT = '# Product (test input)\n';
const posix = process.platform !== 'win32';

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

const build = async (home: string) => runBuild(home, await loadConfig(home), generators);
// the build's refusal, or 'built', as a shell in `cwd` (the home's root) reads it
async function refused(home: string, cwd = home): Promise<string> {
  const spy = vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  try {
    return await build(home).then(() => 'built', (err: Error) => err.message);
  } finally {
    spy.mockRestore();
  }
}

// commits and tags `home` as it is, and syncs it into a fresh consumer: the exit code and stderr
async function releaseAndSync(home: string): Promise<[number, string]> {
  git(home, 'add', '-A');
  git(home, 'commit', '-q', '--allow-empty', '-m', 'release (test input)');
  git(home, 'tag', TAG);
  const digest = sha256(fs.readFileSync(path.join(home, ARTIFACT_PATH)));
  const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
  git(root, 'clone', '-q', home, HOME_URL); // not a copy: a home that is a submodule has its repository elsewhere
  const pinned = { url: HOME_URL, ref: TAG, commit: git(home, 'rev-parse', 'HEAD').trim(), digest };
  write(root, CONFIG_PATH, `${JSON.stringify({ version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: {}, home: pinned }, null, 2)}\n`);
  const io = fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
  return [await syncCommand({}, io), io.stderr.join('\n')];
}
const synced = [0, ''];

async function newHome(): Promise<string> {
  const home = await copyFixture('basic');
  write(home, 'PRODUCT.md', PRODUCT);
  return home;
}

// a repository with one commit of `files`, added to `home` as the submodule `at`
function addSubmodule(home: string, at: string, files: Record<string, string>): void {
  const lib = tempDir('izzy-ds-lib-');
  for (const [rel, data] of Object.entries(files)) write(lib, rel, data);
  initRepo(lib);
  git(home, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, at);
}

// makes each of `rels` a symbolic link in the index, in a repository whose checkout shows links as files
// (core.symlinks=false: what git sets on a disk or an account that can't make them)
function indexLinks(home: string, ...rels: string[]): void {
  git(home, 'config', 'core.symlinks', 'false');
  for (const rel of rels) {
    const target = path.join(tempDir('izzy-ds-target-'), 'target');
    fs.writeFileSync(target, 'real.md');
    git(home, 'update-index', '--add', '--cacheinfo', `120000,${git(home, 'hash-object', '-w', target).trim()},${rel}`);
    fs.rmSync(path.join(home, rel), { force: true });
    git(home, 'checkout', '--', rel);
    expect(fs.lstatSync(path.join(home, rel)).isFile()).toBe(true);
  }
}
const modeOf = (home: string, rel: string) => git(home, 'ls-files', '--stage', '--', rel).slice(0, 6);

const STAGES = '(this stages each file it names as it is now, in place of any version staged before)';
const IN_HOME = "a release needs a file committed in the home itself: move the home's files out of it, into a folder of the home";
const WHY = 'or the file is marked assume-unchanged or skip-worktree';
const spaced = (files: string) => files.replaceAll(', ', ' ');
const inSubmodule = (files: string, at: string) => `${files}: in the submodule ${at}, so the home's commit holds only a link to a commit of it, not the file; ${IN_HOME}`;
const inRepository = (files: string, at: string) => `${files}: in ${at}, a git repository of its own, so git add takes at most a link to a commit of it, not the file; ${IN_HOME}`;
const ignored = (files: string, rule: string) => `${files}: ignored by git (${rule}), so git add leaves it out of the commit; change that rule, or run git --literal-pathspecs add -f -- ${spaced(files)}`;
const link = (files: string, flags = '') =>
  `${files}: a symbolic link in git's index, and git add keeps it one here (core.symlinks is false, ${WHY}); a release needs a regular file: put the text a consumer should get in it (it may hold the link's target now; a generated file needs nothing), then run git -c core.symlinks=true --literal-pathspecs add --renormalize ${flags}-- ${spaced(files)} ${STAGES}`;
const executable = (files: string) =>
  `${files}: executable in git's index (mode 100755), and git add keeps it so here (core.fileMode is false, ${WHY}); a release needs a file that isn't executable: run git update-index --chmod=-x -- ${spaced(files)} (this changes the mode git holds, and stages the file as it is now unless it is marked)`;
const executableOnDisk = (files: string) =>
  `${files}: executable on disk, and git add records that; a release needs a file that isn't executable: run chmod a-x ${spaced(files)}`;
const missing = (files: string, what: string, flags = '') =>
  `${files}: ${what} in git's index and missing on disk, and git add would keep it so once it is written; run git --literal-pathspecs rm --cached ${flags}-- ${spaced(files)}, and git add it like a new file after the build`;
const unfinished = (files: string, what: string, side = 'our side') => `${files}: its merge is not finished, and git add would record it as ${what}, as ${side} has it; resolve it and git add it`;
const unfinishedOnDisk = (files: string) =>
  `${files}: its merge is not finished, and git add would record it as executable, as the file on disk is; run chmod a-x ${spaced(files)}, then resolve it and git add it`;
const marked = (files: string) =>
  `${files}: marked assume-unchanged in git's index, so git add and git commit keep its old bytes in place of those this build writes; run git update-index --no-assume-unchanged -- ${spaced(files)}`;
const refusal = (...parts: string[]) => [...parts, 'every consumer would refuse the release as it is; build again once that is done'].join('; ');

describe('what a release takes of a git tree or index', () => {
  it('is a regular file that is not executable, not a link and not below a submodule', () => {
    const at = (modes: Record<string, string>) => releaseEntryProblem('specs/ext/a.md', (p) => modes[p]);
    expect(at({ 'specs/ext/a.md': '100644' })).toBeNull();
    expect(at({ 'specs/ext/a.md': '100755' })).toEqual({ kind: 'executable', at: 'specs/ext/a.md' });
    expect(at({ 'specs/ext/a.md': '120000' })).toEqual({ kind: 'link', at: 'specs/ext/a.md' });
    expect(at({ 'specs/ext/a.md': '160000' })).toEqual({ kind: 'submodule', at: 'specs/ext/a.md' });
    expect(at({ 'specs/ext/a.md': '100664' })).toEqual({ kind: 'other', at: 'specs/ext/a.md' });
    expect(at({ 'specs/ext': '160000' })).toEqual({ kind: 'submodule', at: 'specs/ext' });
    expect(at({ specs: '160000' })).toEqual({ kind: 'submodule', at: 'specs' });
    expect(at({ 'specs/other': '160000' })).toEqual({ kind: 'absent', at: 'specs/ext/a.md' });
  });
});

// runs every command a refusal prints, cut from its text and as it stands there, in its order, in the reader's shell in `cwd`
function runPrinted(cwd: string, said: string): void {
  const commands = [...said.matchAll(/(?:run|then) ((?:git|chmod) .+?)(?=, then (?:git|chmod|resolve) ?| \(this |, and git add it|; |, then build|$)/g)].map((m) => m[1]!);
  expect(commands.length, said).toBeGreaterThan(0);
  for (const command of commands) runInShell(command, cwd);
}

const checked = async (home: string) => {
  const spy = vi.spyOn(process, 'cwd').mockReturnValue(home);
  const units = await freshnessCheck.run({ root: home, config: await loadConfig(home) } as Parameters<typeof freshnessCheck.run>[0]).finally(() => spy.mockRestore());
  return units.map((u) => [u.outcome, u.detail]);
};

describe('a file in a submodule', () => {
  it('is refused by the build and by check, with no command, and releases once it is moved into the home', async () => {
    const home = await newHome();
    initRepo(home);
    addSubmodule(home, 'specs/ext', { 'a.md': '# A (test input)\n', 'b.md': '# B (test input)\n' });
    const want = refusal(inSubmodule('specs/ext/a.md, specs/ext/b.md', 'specs/ext'));
    expect(await refused(home)).toBe(want);
    expect(fs.existsSync(path.join(home, ARTIFACT_PATH))).toBe(false);
    git(home, 'commit', '-q', '-m', 'the submodule (test input)');
    expect(await refused(home)).toBe(want);
    expect(await checked(home)).toEqual([['error', want]]);
    expect(want).not.toMatch(/run git/); // how a team takes a submodule apart is theirs (review 1 of #315, finding 8)

    for (const name of ['a.md', 'b.md']) fs.renameSync(path.join(home, 'specs/ext', name), path.join(home, 'specs', name));
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('is refused when it is a generated file, named with the submodule that holds it', async () => {
    const home = await newHome();
    initRepo(home);
    addSubmodule(home, 'tokens-dist', { 'readme.txt': 'test input\n' });
    const said = await refused(home);
    expect(said).toContain('tokens-dist/artifact.json, ');
    expect(said).toContain('tokens-dist/registry.json: in the submodule tokens-dist, so ');
    expect(said).not.toContain('PRODUCT.md');
  });

  it('is refused when the listed path is the submodule, and builds once a file is there', async () => {
    const home = await newHome();
    initRepo(home);
    addSubmodule(home, ARTIFACT_PATH, { 'readme.txt': 'test input\n' });
    expect(await refused(home)).toBe(
      refusal(`${ARTIFACT_PATH}: a submodule, so the home's commit holds only a link to a commit of it, not a file; a release needs a file there: move the submodule to another folder`),
    );
    fs.rmSync(path.join(home, ARTIFACT_PATH), { recursive: true });
    expect(modeOf(home, ARTIFACT_PATH)).toBe('160000'); // the next git add takes the file the build writes
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('is no matter in a home that is itself a submodule', async () => {
    const top = tempDir('izzy-ds-top-');
    initRepoWith(top);
    const source = await newHome();
    initRepo(source);
    git(top, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'design');
    const home = path.join(top, 'design');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });
});

function initRepoWith(root: string): void {
  write(root, 'readme.txt', 'test input\n');
  initRepo(root);
}

describe('a file in a repository of its own that the home has not added', () => {
  // a repository with one commit below the home's specs/
  function nest(home: string): void {
    const at = path.join(home, 'specs/ext');
    write(at, 'deep/a.md', '# A (test input)\n');
    initRepo(at);
  }

  it('is refused, and releases once it is moved into the home', async () => {
    const home = await newHome();
    initRepo(home);
    nest(home);
    expect(await refused(home)).toBe(refusal(inRepository('specs/ext/deep/a.md', 'specs/ext')));
    fs.renameSync(path.join(home, 'specs/ext/deep/a.md'), path.join(home, 'specs/a.md'));
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('builds where the home tracks a file below it: git add then takes the others too', async () => {
    const home = await newHome();
    write(home, 'specs/ext/tracked.md', '# Tracked (test input)\n');
    initRepo(home);
    nest(home);
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('builds where the .git below is no repository: git takes the folder for an ordinary one', async () => {
    const home = await newHome();
    initRepo(home);
    write(home, 'specs/one/a.md', '# A (test input)\n');
    fs.mkdirSync(path.join(home, 'specs/one/.git'));
    write(home, 'specs/two/b.md', '# B (test input)\n');
    write(home, 'specs/two/.git', 'gitdir: ../nowhere\n');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });
});

describe('a file git ignores', () => {
  it('is refused with the rule, and each way out releases it', async () => {
    for (const way of ['the command', 'the rule']) {
      const home = await newHome();
      write(home, '.gitignore', '# drafts (test input)\ndraft*.md\n');
      initRepo(home);
      write(home, 'specs/draft.md', '# Draft (test input)\n');
      const said = await refused(home);
      expect(said, way).toBe(refusal(ignored('specs/draft.md', '.gitignore:2: draft*.md')));
      if (way === 'the command') runPrinted(home, said);
      else write(home, '.gitignore', '');
      await build(home);
      expect(await releaseAndSync(home), way).toEqual(synced);
    }
  });

  it('builds when git tracks it all the same, or a later rule keeps it', async () => {
    const home = await newHome();
    write(home, 'specs/draft.md', '# Draft (test input)\n');
    initRepo(home);
    write(home, '.gitignore', '*.md\n!DESIGN.md\n!index.md\n');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });
});

describe("a symbolic link in git's index that the checkout shows as a file", () => {
  it('is refused, edited or not, and the command it names releases it', async () => {
    const home = await newHome();
    initRepo(home);
    indexLinks(home, 'PRODUCT.md');
    expect(await refused(home)).toBe(refusal(link('PRODUCT.md')));
    write(home, 'PRODUCT.md', PRODUCT);
    git(home, 'add', '-A');
    expect(modeOf(home, 'PRODUCT.md')).toBe('120000'); // git add keeps it a link
    expect(await refused(home)).toBe(refusal(link('PRODUCT.md')));
    runPrinted(home, await refused(home));
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it.skipIf(!posix)('builds when a file took its place and git sees that: the next git add makes it a file', async () => {
    const home = await newHome();
    write(home, 'real.md', PRODUCT);
    fs.rmSync(path.join(home, 'PRODUCT.md'));
    fs.symlinkSync('real.md', path.join(home, 'PRODUCT.md'));
    initRepo(home);
    fs.rmSync(path.join(home, 'PRODUCT.md'));
    write(home, 'PRODUCT.md', PRODUCT);
    expect(modeOf(home, 'PRODUCT.md')).toBe('120000');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('is refused when git was told not to look at the file that took its place', async () => {
    for (const [mark, flags] of [['--assume-unchanged', []], ['--skip-worktree', ['--sparse']]] as const) {
      const home = await newHome();
      initRepo(home);
      indexLinks(home, 'PRODUCT.md');
      git(home, 'update-index', mark, 'PRODUCT.md');
      git(home, 'config', 'core.symlinks', 'true');
      write(home, 'PRODUCT.md', PRODUCT);
      const said = await refused(home);
      expect(said, mark).toBe(refusal(link('PRODUCT.md', flags.map((f) => `${f} `).join(''))));
      runPrinted(home, said);
      await build(home);
      expect(await releaseAndSync(home), mark).toEqual(synced);
    }
  });

  it('is refused when it is a generated file or the artifact itself', async () => {
    const home = await newHome();
    initRepo(home);
    await build(home);
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'built (test input)');
    indexLinks(home, 'DESIGN.md', ARTIFACT_PATH);
    const said = await refused(home);
    expect(said).toBe(refusal(link(`DESIGN.md, ${ARTIFACT_PATH}`)));
    runPrinted(home, said);
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('is refused in its own words when it is a generated file missing on disk', async () => {
    for (const [mark, flags] of [[null, ''], ['--skip-worktree', '--sparse ']] as const) {
      const home = await newHome();
      initRepo(home);
      indexLinks(home, 'DESIGN.md');
      git(home, 'commit', '-q', '-m', 'the link (test input)');
      if (mark !== null) git(home, 'update-index', mark, 'DESIGN.md');
      fs.rmSync(path.join(home, 'DESIGN.md'));
      const said = await refused(home);
      expect(said, String(mark)).toBe(refusal(missing('DESIGN.md', 'a symbolic link', flags)));
      runPrinted(home, said);
      await build(home);
      expect(await releaseAndSync(home), String(mark)).toEqual(synced);
    }
  });
});

describe("a file that is executable in git's index", () => {
  it('is refused where git add keeps it so, and the command it names releases it', async () => {
    const home = await newHome();
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'false');
    git(home, 'update-index', '--chmod=+x', 'PRODUCT.md');
    write(home, 'PRODUCT.md', '# Product, edited (test input)\n');
    vi.stubEnv('GIT_CONFIG', path.join(home, 'nowhere')); // `git config` alone reads it; git add goes by the repository's
    const said = await refused(home);
    expect(said).toBe(refusal(executable('PRODUCT.md')));
    vi.stubEnv('GIT_CONFIG', undefined);
    runPrinted(home, said);
    // as the refusal says: the command stages the contents with the mode
    expect(git(home, 'show', ':PRODUCT.md')).toBe('# Product, edited (test input)\n');
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('is refused in its own words when it is a generated file missing on disk', async () => {
    const home = await newHome();
    write(home, 'DESIGN.md', 'x\n');
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'false');
    git(home, 'update-index', '--chmod=+x', 'DESIGN.md');
    git(home, 'commit', '-q', '-m', 'the bit (test input)');
    fs.rmSync(path.join(home, 'DESIGN.md'));
    const said = await refused(home);
    expect(said).toBe(refusal(missing('DESIGN.md', 'executable')));
    runPrinted(home, said);
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  // older than #272: an input that is executable on disk was refused whatever git would record
  it.skipIf(!posix)('builds when only the disk says so and git records a plain file', async () => {
    const home = await newHome();
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'false');
    write(home, 'specs/new.md', '# New (test input)\n');
    for (const rel of ['specs/new.md', 'PRODUCT.md']) fs.chmodSync(path.join(home, rel), 0o755);
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
    git(home, 'config', 'core.fileMode', 'true');
    expect(await refused(home)).toBe(refusal(executableOnDisk('PRODUCT.md, specs/new.md')));
    for (const rel of ['specs/new.md', 'PRODUCT.md']) fs.chmodSync(path.join(home, rel), 0o654); // git looks at the owner's bit
    expect(await refused(home)).toBe('built');
    git(home, 'add', '-A');
    expect([modeOf(home, 'PRODUCT.md'), modeOf(home, 'specs/new.md')]).toEqual(['100644', '100644']);
  });

  it.skipIf(!posix)('builds where git sees that the file on disk is not: the next git add makes it a plain file', async () => {
    const home = await newHome();
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'true');
    git(home, 'update-index', '--chmod=+x', 'PRODUCT.md');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
    git(home, 'update-index', '--chmod=+x', '--assume-unchanged', 'PRODUCT.md');
    git(home, 'update-index', '--chmod=+x', 'PRODUCT.md');
    git(home, 'update-index', '--assume-unchanged', 'PRODUCT.md');
    expect(modeOf(home, 'PRODUCT.md')).toBe('100755');
    expect(await refused(home)).toBe(refusal(executable('PRODUCT.md')));
    fs.chmodSync(path.join(home, 'PRODUCT.md'), 0o755); // the index's bit is still the one git records
    expect(await refused(home)).toBe(refusal(executable('PRODUCT.md')));
  });

  it.skipIf(!posix)('is refused when the build would keep a generated file executable on disk and git records that', async () => {
    const home = await newHome();
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'true');
    await build(home);
    fs.chmodSync(path.join(home, 'DESIGN.md'), 0o755); // tracked by nobody yet: the first git add would record it
    expect(await refused(home)).toBe(refusal(executableOnDisk('DESIGN.md')));
    git(home, 'add', '-A');
    expect(modeOf(home, 'DESIGN.md')).toBe('100755');
    expect(await refused(home)).toBe(refusal(executableOnDisk('DESIGN.md')));
    fs.chmodSync(path.join(home, 'DESIGN.md'), 0o644);
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
    git(home, 'config', 'core.fileMode', 'false'); // git doesn't look at the bit: the commit holds a plain file
    fs.chmodSync(path.join(home, 'DESIGN.md'), 0o755);
    expect(await refused(home)).toBe('built');
  });

});

describe('a listed path whose merge is not finished', () => {
  // a home whose `rel` conflicts: `theirs` and `ours` (the branch checked out) each commit it with their text and mode
  async function conflict(rel: string, theirs: '+' | '-', ours: '+' | '-'): Promise<string> {
    const home = await newHome();
    initRepo(home);
    await build(home);
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'built (test input)');
    git(home, 'config', 'core.fileMode', 'false');
    for (const [branch, sign] of [['theirs', theirs], ['main', ours]] as const) {
      git(home, 'checkout', '-q', ...(branch === 'main' ? [] : ['-b']), branch);
      write(home, rel, `# Text of ${branch} (test input)\n`);
      git(home, 'add', rel);
      git(home, 'update-index', `--chmod=${sign}x`, rel);
      git(home, 'commit', '-q', '-m', `${branch} (test input)`);
    }
    expect(() => git(home, 'merge', '-q', 'theirs')).toThrow();
    expect(git(home, 'ls-files', '--unmerged').split('\n')[1]).toMatch(ours === '+' ? /^100755 \S+ 2\t/ : /^100644 \S+ 2\t/);
    write(home, rel, '# Text of both (test input)\n');
    return home;
  }

  it("is refused as that where our side's mode, which git add keeps, is no file's", async () => {
    const home = await conflict('PRODUCT.md', '-', '+');
    if (posix) fs.chmodSync(path.join(home, 'PRODUCT.md'), 0o644); // git wrote it with our side's bit
    expect(await refused(home)).toBe(refusal(unfinished('PRODUCT.md', 'executable')));
    git(home, 'add', 'PRODUCT.md');
    const said = await refused(home); // now it is a file like any other
    expect(said).toBe(refusal(executable('PRODUCT.md')));
    runPrinted(home, said);
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  // Review 2 of #315, finding 4: the mode is the file's own here, whatever either side has
  it.skipIf(!posix)('is refused as that where the file on disk is executable, and says so', async () => {
    const home = await conflict('PRODUCT.md', '-', '-');
    git(home, 'config', 'core.fileMode', 'true');
    fs.chmodSync(path.join(home, 'PRODUCT.md'), 0o755);
    const said = await refused(home);
    expect(said).toBe(refusal(unfinishedOnDisk('PRODUCT.md')));
    runPrinted(home, said);
    expect(await refused(home)).toBe('built');
    git(home, 'add', 'PRODUCT.md');
    expect(modeOf(home, 'PRODUCT.md')).toBe('100644');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('names the side whose mode git add keeps where ours has no file', async () => {
    const home = await newHome();
    initRepo(home);
    git(home, 'config', 'core.fileMode', 'false');
    const blob = git(home, 'rev-parse', ':PRODUCT.md').trim();
    for (const [sides, side] of [[['100755 1', '100644 3'], 'the common ancestor'], [['100755 3'], 'their side']] as const) {
      git(home, 'rm', '-q', '--cached', '--ignore-unmatch', 'PRODUCT.md');
      const lines = sides.map((s) => `${s.split(' ')[0]} ${blob} ${s.split(' ')[1]}\tPRODUCT.md\n`).join('');
      execFileSync('git', ['update-index', '--index-info'], { cwd: home, input: lines });
      expect(await refused(home)).toBe(refusal(unfinished('PRODUCT.md', 'executable', side)));
      git(home, 'add', 'PRODUCT.md');
      expect(modeOf(home, 'PRODUCT.md')).toBe('100755'); // as foreseen
    }
  });

  it('is refused as that where our side is a link git add keeps', async () => {
    const home = await newHome();
    initRepo(home);
    for (const branch of ['theirs', 'main']) {
      git(home, 'checkout', '-q', ...(branch === 'main' ? [] : ['-b']), branch);
      indexLinks(home, 'PRODUCT.md');
      write(home, 'PRODUCT.md', `${branch}.md`);
      git(home, 'add', 'PRODUCT.md');
      git(home, 'commit', '-q', '-m', `${branch} (test input)`);
    }
    expect(() => git(home, 'merge', '-q', 'theirs')).toThrow();
    write(home, 'PRODUCT.md', PRODUCT);
    expect(await refused(home)).toBe(refusal(unfinished('PRODUCT.md', 'a symbolic link')));
  });

  it('builds where git add records a file: a build is how a conflict in a generated file is settled', async () => {
    for (const rel of ['tokens-dist/registry.json', 'PRODUCT.md']) {
      const home = await conflict(rel, '+', '-');
      if (rel !== 'PRODUCT.md') write(home, rel, git(home, 'show', `HEAD~1:${rel}`)); // a registry the build can read
      expect(await refused(home), rel).toBe('built');
      expect(await releaseAndSync(home), rel).toEqual(synced);
    }
  });
});

describe('a generated file git was told not to look at', () => {
  const CSS = 'tokens-dist/css/tokens.css';
  // a home whose build is committed
  async function builtHome(): Promise<string> {
    const home = await newHome();
    initRepo(home);
    await build(home);
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'built (test input)');
    return home;
  }
  // edits a token, so that the next build writes other CSS
  function editToken(home: string): void {
    const scale = 'tokens/foundation/scale.tokens.json';
    const before = fs.readFileSync(path.join(home, scale), 'utf8');
    const after = before.replace('"value": 12,', '"value": 14,');
    expect(after).not.toBe(before);
    write(home, scale, after);
  }
  // marks `rel` skip-worktree and takes it off the disk, in a sparse checkout whose rules include every path
  function skipIncluded(home: string, rel: string): void {
    git(home, 'config', 'core.sparseCheckout', 'true');
    write(home, '.git/info/sparse-checkout', '/*\n');
    git(home, 'update-index', '--skip-worktree', rel);
    fs.rmSync(path.join(home, rel));
    expect(git(home, 'ls-files', '-v', '--', rel)).toBe(`S ${rel}\n`);
  }

  it('is refused where it is assume-unchanged and the build changes it, and the command it names releases it', async () => {
    const home = await builtHome();
    git(home, 'update-index', '--assume-unchanged', CSS, ARTIFACT_PATH, 'specs/index.md');
    expect(await refused(home)).toBe('built'); // the same bytes: git keeps what the build writes
    editToken(home);
    const said = await refused(home);
    expect(said).toBe(refusal(marked(`${ARTIFACT_PATH}, ${CSS}`)));
    runPrinted(home, said);
    await build(home);
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  // Review 2 of #315, finding 1: git takes the skip-worktree mark away once the build has written a file the rules include
  it('builds where it is skip-worktree: git may take that mark away once the file is there', async () => {
    const home = await builtHome();
    editToken(home);
    skipIncluded(home, CSS);
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
    write(home, 'tokens/foundation/scale.tokens.json', fs.readFileSync(path.join(home, 'tokens/foundation/scale.tokens.json'), 'utf8').replace('"value": 14,', '"value": 12,'));
    git(home, 'update-index', '--skip-worktree', '--assume-unchanged', CSS);
    fs.rmSync(path.join(home, CSS));
    expect(await refused(home)).toBe(refusal(marked(CSS))); // the other mark stays
  });

  it('builds where a skip-worktree entry is a link or executable that git add makes a file', async () => {
    const home = await builtHome();
    indexLinks(home, 'DESIGN.md');
    git(home, 'commit', '-q', '-m', 'the link (test input)');
    git(home, 'config', 'core.symlinks', 'true');
    skipIncluded(home, 'DESIGN.md');
    if (posix) {
      git(home, 'config', 'core.fileMode', 'true');
      git(home, 'update-index', '--chmod=+x', CSS);
      skipIncluded(home, CSS);
    }
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it.skipIf(!posix)('is refused as what the index holds where a skip-worktree entry is no plain file with the mark or without it', async () => {
    const home = await builtHome();
    indexLinks(home, 'DESIGN.md');
    git(home, 'update-index', '--skip-worktree', 'DESIGN.md');
    git(home, 'config', 'core.symlinks', 'true');
    git(home, 'config', 'core.fileMode', 'true');
    fs.chmodSync(path.join(home, 'DESIGN.md'), 0o755);
    expect(await refused(home)).toBe(refusal(link('DESIGN.md', '--sparse ')));
    fs.chmodSync(path.join(home, 'DESIGN.md'), 0o644);
    expect(await refused(home)).toBe('built');
    git(home, 'update-index', '--assume-unchanged', 'DESIGN.md'); // git takes away no mark of this kind
    expect(await refused(home)).toBe(refusal(link('DESIGN.md', '--sparse ')));
  });
});

// Review 2 of #315: each kind of command, cut from the refusal and run by a shell that has to read its quotes, from the
// home's own folder and from elsewhere.
describe("a command the refusal prints, where the home's path and the file's name hold a space and an apostrophe", () => {
  const SPEC = "specs/the team's notes.md";
  const TEXT = '# Notes (test input)\n';
  const commitBit = (home: string, rel: string) => {
    git(home, 'config', 'core.fileMode', 'false');
    git(home, 'update-index', '--chmod=+x', rel);
    git(home, 'commit', '-q', '-m', 'the bit (test input)');
  };
  // what makes the home bad -> a part of the command that names its kind
  const kinds: Record<string, { command: string; posixOnly?: true; spoil: (home: string) => void; after?: (home: string) => void }> = {
    'an ignored file': {
      command: ' add -f -- ',
      spoil: (home) => {
        write(home, '.gitignore', 'the*.md\n');
        git(home, 'rm', '-q', '--cached', '--', SPEC);
      },
    },
    'a link': { command: ' -c core.symlinks=true --literal-pathspecs add --renormalize -- ', spoil: (home) => indexLinks(home, SPEC) },
    'a generated link missing on disk': {
      command: ' rm --cached -- ',
      spoil: (home) => {
        indexLinks(home, 'DESIGN.md');
        git(home, 'commit', '-q', '-m', 'the link (test input)');
        fs.rmSync(path.join(home, 'DESIGN.md'));
      },
    },
    'an executable in the index': { command: ' update-index --chmod=-x -- ', spoil: (home) => commitBit(home, SPEC) },
    'an executable on disk': {
      command: 'chmod a-x ',
      posixOnly: true,
      spoil: (home) => {
        git(home, 'config', 'core.fileMode', 'true');
        fs.chmodSync(path.join(home, SPEC), 0o755);
      },
    },
    'an executable on disk in an unfinished merge': {
      command: 'chmod a-x ',
      posixOnly: true,
      spoil: (home) => {
        git(home, 'config', 'core.fileMode', 'true');
        for (const branch of ['theirs', 'main']) {
          git(home, 'checkout', '-q', ...(branch === 'main' ? [] : ['-b']), branch);
          write(home, SPEC, `# Notes of ${branch} (test input)\n`);
          git(home, 'commit', '-q', '-a', '-m', `${branch} (test input)`);
        }
        expect(() => git(home, 'merge', '-q', 'theirs')).toThrow();
        write(home, SPEC, TEXT);
        fs.chmodSync(path.join(home, SPEC), 0o755);
      },
      after: (home) => void git(home, 'add', '--', SPEC),
    },
    'a generated file marked assume-unchanged': {
      command: ' update-index --no-assume-unchanged -- ',
      spoil: (home) => {
        write(home, 'DESIGN.md', 'old (test input)\n');
        git(home, 'add', 'DESIGN.md');
        git(home, 'commit', '-q', '-m', 'an old one (test input)');
        git(home, 'update-index', '--assume-unchanged', 'DESIGN.md');
      },
    },
    'an input whose old bytes git keeps': {
      command: ' --literal-pathspecs add --renormalize -- ',
      spoil: (home) => {
        git(home, 'update-index', '--assume-unchanged', SPEC);
        write(home, SPEC, '# Notes, edited (test input)\n');
      },
    },
  };
  for (const [kind, { command, posixOnly, spoil, after }] of Object.entries(kinds)) {
    it.skipIf(posixOnly && !posix)(`repairs ${kind}, and the build passes`, async () => {
      for (const elsewhere of [false, true]) {
        const home = path.join(fs.realpathSync.native(tempDir('izzy-ds-quoted-')), "the team's home");
        fs.cpSync(await newHome(), home, { recursive: true });
        write(home, SPEC, TEXT);
        initRepo(home);
        spoil(home);
        const cwd = elsewhere ? tempDir('izzy-ds-elsewhere-') : home;
        const said = await refused(home, cwd);
        expect(said).toContain(command);
        runPrinted(cwd, said);
        expect(await refused(home, cwd)).toBe('built');
        after?.(home);
        expect(await releaseAndSync(home)).toEqual(synced);
      }
    });
  }
});

describe('every bad path at once, and what stays as it was', () => {
  it('comes in one refusal, with files whose bytes git keeps, and with git -C for a shell elsewhere', async () => {
    const home = await newHome();
    write(home, 'specs/one.md', '# One (test input)\n');
    write(home, 'specs/two.md', '# Two (test input)\n');
    initRepo(home);
    addSubmodule(home, 'specs/ext', { 'a.md': '# A (test input)\n' });
    indexLinks(home, 'specs/one.md');
    git(home, 'config', 'core.fileMode', 'false');
    git(home, 'update-index', '--chmod=+x', 'specs/two.md');
    git(home, 'update-index', '--assume-unchanged', 'PRODUCT.md');
    write(home, 'PRODUCT.md', '# Product, edited (test input)\n');
    const said = await refused(home);
    expect(said).toBe(
      [
        inSubmodule('specs/ext/a.md', 'specs/ext'),
        link('specs/one.md'),
        executable('specs/two.md'),
        `PRODUCT.md: git's index holds other bytes than the working tree and git sees no change, so git add and git commit keep the old bytes and every consumer would refuse the release; run git --literal-pathspecs add --renormalize -- PRODUCT.md ${STAGES}, then build`,
      ].join('; '),
    );
    const elsewhere = await refused(home, tempDir('izzy-ds-elsewhere-'));
    expect(elsewhere).toMatch(/run git -C \S+ update-index --chmod=-x -- specs\/two\.md /);
    expect(elsewhere).toMatch(/run git -C \S+ -c core\.symlinks=true --literal-pathspecs add --renormalize -- specs\/one\.md /);
  });

  it('a first build, whose generated files have no index entry yet, builds and syncs', async () => {
    const home = await newHome();
    initRepo(home);
    expect(git(home, 'ls-files', '--', 'tokens-dist', 'DESIGN.md')).toBe('');
    expect(await refused(home)).toBe('built');
    expect(await releaseAndSync(home)).toEqual(synced);
  });

  it('a home in no repository builds', async () => {
    const home = await newHome();
    write(home, '.gitignore', 'PRODUCT.md\n');
    fs.chmodSync(path.join(home, 'PRODUCT.md'), 0o755); // no git records either
    expect(await refused(home)).toBe('built');
  });
});
