// Codex re-check, round 2, group c (R4-8): an LF file with git's `ident` attribute holds an expanded `$Id: <hash> $` in
// the working tree, which `git add` collapses to `$Id$`, so the build hashed bytes the commit never held and every
// consumer refused the release. The build refuses such an attribute (and a filter or a working-tree-encoding) instead;
// with the attribute unset the same home builds, is tagged and syncs. Every file and config below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, pathspecBatches } from '../../src/lifecycle/home/artifact.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const HOME_URL = 'vendor/home'; // test input
const TAG = 'izzy-ds-home@0.1.0'; // test input
const PRODUCT = '# Product (test input)\n\nRevision $Id$\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const consumerConfig = (home: object) =>
  JSON.stringify({ version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: {}, home }, null, 2) + '\n';

beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

// a home whose PRODUCT.md is committed with `$Id$` and checked out again, so git expanded it in the working tree
async function identHome(): Promise<string> {
  const home = await copyFixture('basic');
  git(home, 'init', '-q', '-b', 'main');
  write(home, '.gitattributes', '*.md ident\n');
  write(home, 'PRODUCT.md', PRODUCT);
  git(home, 'add', '-A');
  git(home, 'commit', '-q', '-m', 'source (test input)');
  fs.rmSync(path.join(home, 'PRODUCT.md'));
  git(home, 'checkout', '--', 'PRODUCT.md');
  return home;
}

const build = async (home: string) => runBuild(home, await loadConfig(home), generators);
const refused = (home: string): Promise<string> => build(home).then(() => 'built', (err: Error) => err.message);

// Makes git's index entry of each file older than the index itself, so git doesn't read the file again to be sure (its
// "racily clean" rule, git's Documentation/technical/racy-git): what a second between two steps does, without the wait.
function settle(home: string, ...rels: string[]): void {
  const old = new Date('2020-01-01T00:00:00Z');
  for (const rel of rels) fs.utimesSync(path.join(home, rel), old, old);
  git(home, 'update-index', '-q', '--refresh');
}

// commits and tags `home` as it was built, and syncs it into a fresh consumer: the exit code and stderr
async function releaseAndSync(home: string): Promise<[number, string[]]> {
  git(home, 'add', '-A');
  git(home, 'commit', '-q', '-m', 'release (test input)');
  git(home, 'tag', TAG);
  const digest = sha256(fs.readFileSync(path.join(home, ARTIFACT_PATH)));
  const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
  fs.cpSync(home, path.join(root, HOME_URL), { recursive: true });
  write(root, CONFIG_PATH, consumerConfig({ url: HOME_URL, ref: TAG, commit: git(home, 'rev-parse', 'HEAD').trim(), digest }));
  const io = fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
  return [await syncCommand({}, io), io.stderr];
}

describe('a home file git converts on commit (R4-8)', { timeout: 300_000 }, () => {
  it('an LF file with ident, expanded in the working tree, is refused at build time, naming the attribute', async () => {
    const home = await identHome();
    expect(fs.readFileSync(path.join(home, 'PRODUCT.md'), 'utf8')).toMatch(/\$Id: [0-9a-f]{40,64} \$/);
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(
      /^PRODUCT\.md has the git attribute ident, so git commits other bytes than the working tree holds and every consumer would refuse the release; give it "-ident" in \.gitattributes/,
    );
  });

  it('a filter (Git LFS) and a working-tree-encoding are refused too', async () => {
    const home = await copyFixture('basic');
    git(home, 'init', '-q', '-b', 'main');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    write(home, '.gitattributes', 'PRODUCT.md filter=lfs\n');
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(/^PRODUCT\.md has the git attribute filter=lfs, /);
    write(home, '.gitattributes', 'PRODUCT.md working-tree-encoding=UTF-16LE\n');
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(/^PRODUCT\.md has the git attribute working-tree-encoding=UTF-16LE, /);
  });

  // Issue #262: this test once had no renormalize step, and passed only while git's index was as old as PRODUCT.md (git
  // then reads the file again); `settle` takes the clock out of it.
  it('builds, tags and syncs once the attribute is unset and the file is added again', async () => {
    const home = await identHome();
    settle(home, 'PRODUCT.md');
    write(home, '.gitattributes', '*.md ident\nPRODUCT.md -ident\n');
    git(home, 'add', '--renormalize', '--', 'PRODUCT.md');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });
});

// Issue #262: `git add` compares a file's size and times with its index entry, never its attributes, so once
// `.gitattributes` stops converting a file git goes on taking it for unchanged: the commit keeps the blob it had, the
// artifact lists the working tree's bytes, and every consumer refused the release. The build refuses first.
describe("a home file git's index holds with other bytes (issue #262)", { timeout: 300_000 }, () => {
  const refusal = (files: string, flags = '') =>
    `${files}: git's index holds other bytes than the working tree and git sees no change, so git add and git commit keep the old bytes and every consumer would refuse the release; run git add --renormalize ${flags}-- ${files.replaceAll(', ', ' ')}, then build`;

  // a home whose `rels` were committed through a clean filter (upper case) that .gitattributes no longer names
  async function unfilteredHome(...rels: string[]): Promise<string> {
    const home = await copyFixture('basic');
    git(home, 'init', '-q', '-b', 'main');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    git(home, 'config', 'filter.upper.clean', 'tr a-z A-Z');
    write(home, '.gitattributes', rels.map((r) => `${r} filter=upper\n`).join(''));
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'source (test input)');
    settle(home, ...rels);
    write(home, '.gitattributes', '# no attribute (test input)\n');
    return home;
  }

  it('is refused when its ident attribute was unset since', async () => {
    const home = await identHome();
    settle(home, 'PRODUCT.md');
    write(home, '.gitattributes', '*.md ident\nPRODUCT.md -ident\n');
    expect(await refused(home)).toBe(refusal('PRODUCT.md'));
  });

  it("is refused after a checkout that changed nothing, and the attribute refusal's own way out releases it", async () => {
    const home = await identHome();
    settle(home, 'PRODUCT.md');
    expect(await refused(home)).toBe(
      'PRODUCT.md has the git attribute ident, so git commits other bytes than the working tree holds and every consumer would refuse the release; give it "-ident" in .gitattributes (or remove the line that sets it), run git add --renormalize -- PRODUCT.md, then build',
    );
    write(home, '.gitattributes', '*.md ident\nPRODUCT.md -ident\n');
    git(home, 'checkout', '--', 'PRODUCT.md'); // what the refusal said before: git takes the file for unchanged here too
    expect(await refused(home)).toBe(refusal('PRODUCT.md'));
    git(home, 'add', '--renormalize', '--', 'PRODUCT.md');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  it('is refused when the filter it was committed through is gone, and the named command releases it', async () => {
    const home = await unfilteredHome('PRODUCT.md');
    expect(await refused(home)).toBe(refusal('PRODUCT.md'));
    git(home, 'add', '--renormalize', '--', 'PRODUCT.md');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  it('every such file is named, not the first', async () => {
    const tokens = (await loadTokenSource(await copyFixture('basic'))).files.toSorted();
    expect(tokens.length).toBeGreaterThan(1);
    const home = await unfilteredHome('PRODUCT.md', ...tokens);
    expect(await refused(home)).toBe(refusal(['PRODUCT.md', ...tokens].join(', ')));
  });

  it('is refused in a home below the top of its repository, with sha1 and with sha256 objects', async () => {
    for (const format of ['sha1', 'sha256']) {
      const top = tempDir('izzy-ds-mono-');
      const home = path.join(top, 'design');
      fs.cpSync(await copyFixture('basic'), home, { recursive: true });
      git(top, 'init', '-q', '-b', 'main', `--object-format=${format}`);
      write(home, 'PRODUCT.md', PRODUCT);
      write(home, '.gitattributes', '*.md ident\n');
      git(top, 'add', '-A');
      git(top, 'commit', '-q', '-m', 'source (test input)');
      fs.rmSync(path.join(home, 'PRODUCT.md'));
      git(home, 'checkout', '--', 'PRODUCT.md');
      settle(home, 'PRODUCT.md');
      write(home, '.gitattributes', '# no attribute (test input)\n');
      expect(await refused(home), format).toBe(refusal('PRODUCT.md'));
      git(home, 'add', '--renormalize', '--', 'PRODUCT.md');
      expect(await refused(home), format).toBe('built');
      write(home, 'PRODUCT.md', '# Product, edited (test input)\n'); // git sees this one as changed
      expect(await refused(home), format).toBe('built');
    }
  });

  it('an edit git was told not to look at is refused, with the command git takes for it', async () => {
    for (const [mark, flags] of [['--assume-unchanged', []], ['--skip-worktree', ['--sparse']]] as const) {
      const home = await copyFixture('basic');
      write(home, 'PRODUCT.md', '# Product (test input)\n');
      initRepo(home);
      git(home, 'update-index', mark, 'PRODUCT.md');
      write(home, 'PRODUCT.md', '# Product, edited (test input)\n');
      expect(await refused(home), mark).toBe(refusal('PRODUCT.md', flags.map((f) => `${f} `).join('')));
      git(home, 'add', '--renormalize', ...flags, '--', 'PRODUCT.md');
      await build(home);
      expect(await releaseAndSync(home), mark).toEqual([0, []]);
    }
  });

  it('a file git sees as changed builds: the next git add takes its bytes', async () => {
    const home = await unfilteredHome('PRODUCT.md');
    write(home, 'PRODUCT.md', '# Product, edited (test input)\n');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  it('an untracked file builds, and is committed as it is', async () => {
    const home = await copyFixture('basic');
    initRepo(home);
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  it('a correct home builds whatever pathspec variables the environment has, and a stale one is still refused', async () => {
    const home = await copyFixture('basic');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    initRepo(home);
    const stale = await unfilteredHome('PRODUCT.md');
    for (const name of ['GIT_ICASE_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS']) {
      vi.stubEnv(name, '1');
      expect(await refused(home), name).toBe('built');
      expect(await refused(stale), name).toBe(refusal('PRODUCT.md'));
      vi.stubEnv(name, undefined);
    }
  });

  it('a home in no git repository builds: there is no commit to differ from', async () => {
    const home = await copyFixture('basic');
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(home));
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    await build(home);
    expect(JSON.parse(fs.readFileSync(path.join(home, ARTIFACT_PATH), 'utf8')).files).toHaveProperty(['PRODUCT.md']);
  });

  it('a generated file builds: the build writes it anew, so git reads it again', async () => {
    const home = await copyFixture('basic');
    git(home, 'init', '-q', '-b', 'main');
    await build(home);
    git(home, 'config', 'filter.upper.clean', 'tr a-z A-Z');
    write(home, '.gitattributes', 'DESIGN.md filter=upper\n');
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'source (test input)');
    settle(home, 'DESIGN.md');
    write(home, '.gitattributes', '# no attribute (test input)\n');
    expect(git(home, 'diff-files', '--name-only', '--', 'DESIGN.md')).toBe('');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  it.skipIf(process.platform === 'win32')('the comparison runs no filter, hook or fsmonitor of the repository and leaves its index as it is', async () => {
    const home = await unfilteredHome('PRODUCT.md');
    const ran = path.join(tempDir('izzy-ds-ran-'), 'ran');
    const hook = path.join(home, '.git', 'hooks', 'post-index-change');
    // beside the inputs, a file under a filter whose entry git would read again (as new as the index)
    write(home, 'notes.txt', 'notes (test input)\n');
    git(home, 'add', 'notes.txt');
    git(home, 'config', 'filter.mark.clean', `echo filter >> '${ran}'; cat`);
    write(home, '.gitattributes', 'notes.txt filter=mark\n');
    const same = fs.statSync(path.join(home, 'notes.txt')).mtime;
    fs.utimesSync(path.join(home, '.git/index'), same, same);
    git(home, 'diff-files', '--name-only');
    expect(fs.readFileSync(ran, 'utf8')).toContain('filter'); // a comparison of the whole tree does run it
    fs.rmSync(ran);
    write(home, '.git/hooks/post-index-change', `#!/bin/sh\necho hook >> '${ran}'\n`);
    fs.chmodSync(hook, 0o755);
    git(home, 'config', 'core.fsmonitor', hook);
    const index = fs.readFileSync(path.join(home, '.git/index'));
    expect(await refused(home)).toBe(refusal('PRODUCT.md'));
    expect(fs.existsSync(ran)).toBe(false);
    expect(fs.readFileSync(path.join(home, '.git/index')).equals(index)).toBe(true);
  });

  it('asks git about many files in one call, and in more only past what a command line holds', () => {
    expect(pathspecBatches([], 10)).toEqual([]);
    expect(pathspecBatches(['a', 'b', 'c'], 10)).toEqual([['a', 'b', 'c']]);
    expect(pathspecBatches(['aaaa', 'bbbb', 'cc'], 10)).toEqual([['aaaa', 'bbbb'], ['cc']]);
    expect(pathspecBatches(['\u00e9\u00e9\u00e9', 'b'], 7)).toEqual([['\u00e9\u00e9\u00e9'], ['b']]); // bytes, each path with its separator
    expect(pathspecBatches(['longer than the most', 'b'], 7)).toEqual([['longer than the most'], ['b']]);
  });
});
