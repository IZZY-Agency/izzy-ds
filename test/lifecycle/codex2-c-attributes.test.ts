// Codex re-check, round 2, group c (R4-8): an LF file with git's `ident` attribute holds an expanded `$Id: <hash> $` in
// the working tree, which `git add` collapses to `$Id$`, so the build hashed bytes the commit never held and every
// consumer refused the release. The build refuses such an attribute (and a filter or a working-tree-encoding) instead;
// with the attribute unset the same home builds, is tagged and syncs. Every file and config below is a test input.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, pathspecBatches, renormalizeCommands } from '../../src/lifecycle/home/artifact.js';
import { printedWord } from '../../src/lifecycle/shell.js';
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
// the build's refusal, or 'built', as a shell in `cwd` (the home's root) reads it
async function refused(home: string, cwd = home): Promise<string> {
  const spy = vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  try {
    return await build(home).then(() => 'built', (err: Error) => err.message);
  } finally {
    spy.mockRestore();
  }
}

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
      /^PRODUCT\.md has the git attribute ident, so git commits other bytes than the working tree holds and every consumer would refuse the release; give it "-ident" in the file that sets it \(/,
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
    `${files}: git's index holds other bytes than the working tree and git sees no change, so git add and git commit keep the old bytes and every consumer would refuse the release; run git --literal-pathspecs add --renormalize ${flags}-- ${files.replaceAll(', ', ' ')} (this stages each file it names as it is now, in place of any version staged before), then build`;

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
      'PRODUCT.md has the git attribute ident, so git commits other bytes than the working tree holds and every consumer would refuse the release; give it "-ident" in the file that sets it (a .gitattributes file of the repository, the repository\'s info/attributes, or your own or the system\'s git attributes file), run git --literal-pathspecs add --renormalize -- PRODUCT.md (this stages each file it names as it is now, in place of any version staged before), or the usual git add for a file git doesn\'t track yet, then build',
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

  it('a file whose merge is not finished builds: git add ends the merge with the bytes it holds', async () => {
    const home = await copyFixture('basic');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    initRepo(home);
    for (const [branch, text] of [['theirs', 'their line'], ['main', 'our line']] as const) {
      if (branch === 'theirs') git(home, 'checkout', '-q', '-b', branch);
      else git(home, 'checkout', '-q', branch);
      write(home, 'PRODUCT.md', `# Product, ${text} (test input)\n`);
      git(home, 'commit', '-q', '-am', `${text} (test input)`);
    }
    expect(() => git(home, 'merge', '-q', 'theirs')).toThrow();
    expect(git(home, 'ls-files', '--unmerged').trim().split('\n')).toHaveLength(3);
    write(home, 'PRODUCT.md', '# Product, both lines (test input)\n');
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

  // the commands a refusal prints, as the shell runs them
  const printed = (message: string): string[] => [...message.matchAll(/(?:run|then) (git (?:-C .+? )?--literal-pathspecs add .+?)(?=, then git| \(this stages )/g)].map((m) => m[1]!);

  // Review of #268, finding 10: a checkout leaves the file as it is once git add --renormalize recorded it, and git leaves
  // a lone CR alone, so the way out is the file itself; each start is a state a home reaches
  it('the CR refusal says what repairs the file, from every state it can be in', async () => {
    const starts: Record<string, (home: string) => void> = {
      'LF in git, CRLF from core.autocrlf': (home) => {
        write(home, 'PRODUCT.md', '# Product (test input)\n\nline\n');
        initRepo(home);
        git(home, 'config', 'core.autocrlf', 'true');
        fs.rmSync(path.join(home, 'PRODUCT.md'));
        git(home, 'checkout', '--', 'PRODUCT.md');
        settle(home, 'PRODUCT.md');
      },
      'CRLF in git': (home) => {
        write(home, 'PRODUCT.md', '# Product (test input)\r\n\r\nline\r\n');
        initRepo(home);
        settle(home, 'PRODUCT.md');
      },
      'CRLF with an edit not added': (home) => {
        write(home, 'PRODUCT.md', '# Product (test input)\r\n');
        initRepo(home);
        write(home, 'PRODUCT.md', '# Product (test input)\r\n\r\nline\r\n');
      },
      untracked: (home) => {
        initRepo(home);
        write(home, 'PRODUCT.md', '# Product (test input)\r\n\r\nline\r\n');
      },
      'a lone CR': (home) => {
        write(home, 'PRODUCT.md', '# Product (test input)\n\rline\n');
        initRepo(home);
        settle(home, 'PRODUCT.md');
      },
    };
    for (const [name, start] of Object.entries(starts)) {
      const home = await copyFixture('basic');
      start(home);
      const file = path.join(home, 'PRODUCT.md');
      expect(fs.readFileSync(file, 'utf8'), name).toContain('\r');
      expect(await refused(home), name).toBe(
        'PRODUCT.md has CR (\\r) line endings in the working tree, and git may commit other bytes than the ones izzy-ds hashes, so every consumer would refuse the release; add the line `/PRODUCT.md text eol=lf` to .gitattributes in the home\'s root folder, so git checks it out with LF, save the file with LF line endings, then build',
      );
      write(home, '.gitattributes', '/PRODUCT.md text eol=lf\n');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n'));
      const lf = '# Product (test input)\n\nline\n';
      expect(fs.readFileSync(file, 'utf8'), name).toBe(lf);
      await build(home);
      expect(await releaseAndSync(home), name).toEqual([0, []]);
      const clone = path.join(tempDir('izzy-ds-clone-'), 'home');
      git(home, '-c', 'core.autocrlf=true', 'clone', '-q', home, clone);
      expect(fs.readFileSync(path.join(clone, 'PRODUCT.md'), 'utf8'), name).toBe(lf);
    }
  });

  // Review 2 of #268, finding 7: gitattributes reads a name as a pattern, matched in every folder unless it starts with a slash
  it.skipIf(process.platform === 'win32')('the line the CR refusal prints is for the file it names and no other', async () => {
    const others = ['specs/a.md', 'specs/PRODUCT.md', 'specs/ab.md', 'specs/a b.md'];
    for (const rel of ['PRODUCT.md', 'specs/[a].md', 'specs/a b.md', 'specs/[a] b.md', 'specs/#a.md', 'specs/!a.md']) {
      const home = await copyFixture('basic');
      git(home, 'init', '-q', '-b', 'main');
      const beside = others.filter((o) => o !== rel);
      for (const o of beside) write(home, o, '# Beside it (test input)\n');
      write(home, rel, '# Named (test input)\r\n');
      const line = /add the line `(.+?)` to \.gitattributes in the home's root folder/.exec(await refused(home))?.[1];
      write(home, '.gitattributes', `${line}\n`);
      const eol = (f: string) => git(home, 'check-attr', '-z', 'eol', '--', f).split('\0')[2];
      expect(eol(rel), `${rel}: ${line}`).toBe('lf');
      expect(beside.map(eol), `${rel}: ${line}`).toEqual(beside.map(() => 'unspecified'));
      write(home, rel, '# Named (test input)\n');
      expect(await refused(home), rel).toBe('built');
    }
  });

  // Review of #268, finding 9: .git/info/attributes wins over .gitattributes, which wins over core.attributesFile
  it.skipIf(process.platform === 'win32')("the attribute refusal's way out holds wherever the attribute is set", async () => {
    for (const where of ['.gitattributes', '.git/info/attributes', 'core.attributesFile']) {
      const home = await copyFixture('basic');
      git(home, 'init', '-q', '-b', 'main');
      git(home, 'config', 'filter.upper.clean', 'tr a-z A-Z');
      const file = where === 'core.attributesFile' ? path.join(tempDir('izzy-ds-attributes-'), 'attributes') : path.join(home, where);
      if (where === 'core.attributesFile') git(home, 'config', where, file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '*.md filter=upper\n');
      write(home, 'PRODUCT.md', '# Product (test input)\n');
      git(home, 'add', '-A');
      git(home, 'commit', '-q', '-m', 'source (test input)');
      settle(home, 'PRODUCT.md');
      const commands = printed(await refused(home));
      expect(commands, where).toEqual(['git --literal-pathspecs add --renormalize -- DESIGN.md']); // the first in order: every *.md has it
      fs.appendFileSync(file, '*.md -filter\n');
      expect(await refused(home), where).toBe(refusal('PRODUCT.md'));
      execFileSync('/bin/sh', ['-c', printed(await refused(home))[0]!], { cwd: home });
      await build(home);
      expect(await releaseAndSync(home), where).toEqual([0, []]);
    }
  });

  it("the attribute refusal's way out holds for a file git doesn't track yet", async () => {
    const home = await copyFixture('basic');
    initRepo(home);
    git(home, 'config', 'filter.upper.clean', 'tr a-z A-Z');
    write(home, '.gitattributes', 'PRODUCT.md filter=upper\n');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    expect(await refused(home)).toContain(", or the usual git add for a file git doesn't track yet, then build");
    write(home, '.gitattributes', 'PRODUCT.md filter=upper\nPRODUCT.md -filter\n');
    git(home, 'add', 'PRODUCT.md');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  // Review of #268, finding 8
  it.skipIf(process.platform === 'win32')('the printed command adds the file it names and no other its name would match as a pattern', async () => {
    const home = await copyFixture('basic');
    git(home, 'init', '-q', '-b', 'main');
    write(home, 'specs/[a].md', '# Bracketed (test input)\n');
    write(home, 'specs/a.md', '# Plain (test input)\n');
    git(home, 'config', 'filter.upper.clean', 'tr a-z A-Z');
    write(home, '.gitattributes', 'specs/\\[a\\].md filter=upper\n');
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'source (test input)');
    settle(home, 'specs/[a].md');
    write(home, '.gitattributes', '# no attribute (test input)\n');
    write(home, 'specs/a.md', '# Plain, edited and not to be staged (test input)\n');
    const message = await refused(home);
    expect(message).toMatch(/^specs\/\[a\]\.md: git's index holds/);
    const commands = printed(message);
    expect(commands).toHaveLength(1);
    execFileSync('/bin/sh', ['-c', commands[0]!], { cwd: home });
    expect(git(home, 'diff', '--cached', '--name-only').trim()).toBe('specs/[a].md');
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
  });

  // Review 2 of #268, finding 5
  it.skipIf(process.platform === 'win32')('the command printed to a shell elsewhere works on the home, not on the repository the shell is in', async () => {
    const home = path.join(fs.realpathSync.native(tempDir('izzy-ds-elsewhere-')), 'the home');
    fs.renameSync(await unfilteredHome('PRODUCT.md'), home); // moved, so git's index still takes its files for unchanged
    expect(git(home, 'cat-file', 'blob', ':PRODUCT.md')).toBe('# PRODUCT (TEST INPUT)\n');
    const other = await copyFixture('basic');
    write(other, 'PRODUCT.md', '# Another product (test input)\n');
    initRepo(other);
    write(other, 'PRODUCT.md', '# Another product, not to be staged (test input)\n');
    const [command] = printed(await refused(home, other));
    expect(command).toBe(`git -C '${home}' --literal-pathspecs add --renormalize -- PRODUCT.md`);
    execFileSync('/bin/sh', ['-c', command!], { cwd: other });
    expect(git(other, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(home, 'cat-file', 'blob', ':PRODUCT.md')).toBe('# Product (test input)\n');
    expect(await refused(home, other)).toBe('built');
  });

  it('many files are named each, their commands in lengths a shell takes', async () => {
    const words = Array.from({ length: 1500 }, (_, i) => `specs/part-${i}.md`);
    const commands = renormalizeCommands(words, false);
    expect(commands.length).toBeGreaterThan(1);
    for (const c of commands) expect(c.length).toBeLessThanOrEqual(8000);
    expect(commands.flatMap((c) => c.replace('git --literal-pathspecs add --renormalize -- ', '').split(' '))).toEqual(words);
    expect(renormalizeCommands(['a b.md'], true)).toEqual([`git --literal-pathspecs add --renormalize --sparse -- ${printedWord('a b.md')}`]);
  });

  // Review of #268, finding 11: only "no repository at all" skips the comparison; git's exit status says so, not its words
  it('a home in a broken or bare repository is refused with what git said, never taken for one in none', async () => {
    const refusedAs = (why: string) => `the home's git repository can't be used (${why}), so izzy-ds can't tell whether git commits the bytes it hashes; repair it, then build`;
    const top = fs.realpathSync.native(tempDir('izzy-ds-broken-'));
    const main = path.join(top, 'main');
    fs.cpSync(await copyFixture('basic'), main, { recursive: true });
    write(main, 'PRODUCT.md', '# Product (test input)\n');
    initRepo(main);
    const linked = path.join(top, 'linked');
    git(main, 'worktree', 'add', '-q', linked);
    expect(await refused(linked)).toBe('built');
    fs.rmSync(path.join(main, '.git/worktrees'), { recursive: true });
    const said = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: linked, encoding: 'utf8' });
    expect(said.status).not.toBe(0);
    expect(await refused(linked)).toBe(refusedAs(said.stderr.split('\n')[0]!));

    const empty = await copyFixture('basic');
    fs.mkdirSync(path.join(empty, '.git'));
    expect(await refused(empty)).toMatch(/^the home's git repository can't be used \(fatal: not a git repository/);

    // review 2, finding 1: a marker is looked at, never followed
    if (process.platform !== 'win32') {
      const dangling = await copyFixture('basic');
      fs.symlinkSync(path.join(top, 'gone'), path.join(dangling, '.git'));
      expect(await refused(dangling)).toMatch(/^the home's git repository can't be used \(fatal: /);
    }

    const noTree = "git says it has no work tree here: it is bare, or the home is inside a .git folder";
    const bare = path.join(top, 'bare.git');
    git(top, 'init', '-q', '--bare', bare);
    fs.cpSync(await copyFixture('basic'), path.join(bare, 'home'), { recursive: true });
    expect(await refused(path.join(bare, 'home'))).toBe(refusedAs(noTree));
    const bareByConfig = await copyFixture('basic');
    initRepo(bareByConfig);
    git(bareByConfig, 'config', 'core.bare', 'true');
    expect(await refused(bareByConfig)).toBe(refusedAs(noTree));
  });

  // Review 2 of #268, finding 2: the source commit is read where GIT_DIR points, the attributes and the index where the
  // home's folder is, so the build goes on only when both are one repository (git exports GIT_DIR to a linked worktree's hooks)
  it('variables that select another repository or work tree than the home is in refuse the build', async () => {
    const top = fs.realpathSync.native(tempDir('izzy-ds-selected-'));
    const [home, other, linked] = ['home', 'other', 'linked'].map((d) => path.join(top, d)) as [string, string, string];
    for (const root of [home, other]) {
      fs.cpSync(await copyFixture('basic'), root, { recursive: true });
      initRepo(root);
    }
    git(home, 'worktree', 'add', '-q', linked);
    const plain = await copyFixture('basic');
    const selects = (name: string, unset = name) =>
      `the home's git repository can't be used (${name} in the environment selects another one than the home's folder is in), so izzy-ds can't tell whether git commits the bytes it hashes; unset ${unset}, then build`;
    const run = async (root: string, env: Record<string, string>) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const message = await refused(root);
      for (const name of Object.keys(env)) vi.stubEnv(name, undefined);
      return message;
    };
    expect(await run(home, { GIT_DIR: path.join(other, '.git') })).toBe(selects('GIT_DIR'));
    expect(await run(home, { GIT_WORK_TREE: other })).toBe(selects('GIT_WORK_TREE'));
    expect(await run(home, { GIT_DIR: path.join(top, 'gone') })).toBe(selects('GIT_DIR'));
    expect(await run(plain, { GIT_DIR: path.join(home, '.git'), GIT_WORK_TREE: plain })).toBe(selects('GIT_DIR'));
    // the same repository, as a hook's environment names it
    expect(await run(home, { GIT_DIR: path.join(home, '.git'), GIT_WORK_TREE: home })).toBe('built');
    expect(await run(linked, { GIT_DIR: git(linked, 'rev-parse', '--absolute-git-dir').trim() })).toBe('built');
    expect(await run(linked, { GIT_DIR: path.join(linked, '.git') })).toBe('built');
  });

  // Review 2 of #268, finding 3
  it('an attribute with an empty value is a whole answer, judged as that attribute', async () => {
    const home = await copyFixture('basic');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    write(home, '.gitattributes', 'PRODUCT.md ident=\n');
    initRepo(home);
    await build(home);
    expect(await releaseAndSync(home)).toEqual([0, []]);
    write(home, '.gitattributes', 'PRODUCT.md filter=\n');
    expect(await refused(home)).toMatch(/^PRODUCT\.md has the git attribute filter=, /);
  });

  it.skipIf(process.platform === 'win32')('an answer of git that is not whole is refused, never believed', async () => {
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const pathBefore = process.env.PATH!;
    const oid = 'a'.repeat(40);
    // `answer`: what printf prints instead of the real git's answer to `command`, or the shell line that makes it from the
    // real one (`$real`) (test input)
    const faults: [command: string, what: string, answer: string | { from: string }][] = [
      ['rev-parse --is-inside-work-tree', 'neither true nor false', 'perhaps\\n'],
      ['rev-parse --is-inside-work-tree', 'more than its line', 'true \\n'],
      ['rev-parse --is-inside-work-tree', 'no line end', 'true'],
      ['check-attr', 'nothing', ''],
      ['check-attr', 'one path of many', 'PRODUCT.md\\0ident\\0unspecified\\0'],
      ['check-attr', 'a missing field', 'PRODUCT.md\\0ident\\0'],
      ['check-attr', 'one answer more than asked', { from: `"$real" "$@"; printf 'other.md\\0ident\\0unspecified\\0'` }],
      ['check-attr', 'other paths than asked', { from: `"$real" "$@" | tr P Q` }],
      ['ls-files', 'no path', `H 100644 ${oid} 0\\0`],
      ['ls-files', 'no closing NUL', `H 100644 ${oid} 0\\tPRODUCT.md`],
      ['ls-files', 'a short object id', 'H 100644 abc 0\\tPRODUCT.md\\0'],
      ['ls-files', 'a tag it never prints here', { from: `"$real" "$@" | tr H Q` }],
      ['ls-files', 'no stage', `H 100644 ${oid}\\tPRODUCT.md\\0`],
      ['ls-files', 'a path that was not asked for', `H 100644 ${oid} 0\\tother.md\\0`],
      ['ls-files', 'one path twice', `H 100644 ${oid} 0\\tPRODUCT.md\\0H 100644 ${oid} 0\\tPRODUCT.md\\0`],
      ['ls-files', 'a mode no index holds', `H 100664 ${oid} 0\\tPRODUCT.md\\0`],
      ['config', 'neither true nor false', 'perhaps\\0'],
      ['config', 'nothing', ''],
      ['diff-files', 'no closing NUL', 'PRODUCT.md'],
      ['diff-files', 'a path that was not asked for', 'PRODUCT.md\\0other.md\\0'],
    ];
    for (const [command, what, answer] of faults) {
      const home = await unfilteredHome('PRODUCT.md');
      if (command === 'config') git(home, 'update-index', '--chmod=+x', 'PRODUCT.md'); // the build asks core.fileMode only then
      const bin = fs.realpathSync.native(tempDir('izzy-ds-git-'));
      write(bin, 'git', `#!/bin/sh\nreal='${real}'\ncase " $* " in *" ${command} "*) ${typeof answer === 'string' ? `printf '${answer}'` : answer.from}; exit 0;; esac\nexec "$real" "$@"\n`);
      fs.chmodSync(path.join(bin, 'git'), 0o755);
      vi.stubEnv('PATH', `${bin}${path.delimiter}${pathBefore}`);
      expect(await refused(home), `${command}: ${what}`).toMatch(new RegExp(`git ${command.split(' ')[0]} gave an answer izzy-ds can't read \\(.+\\)`));
      vi.stubEnv('PATH', pathBefore);
    }
  });

  it('asks git about many files in one call, and in more only past what a command line holds', () => {
    expect(pathspecBatches([], 10)).toEqual([]);
    expect(pathspecBatches(['a', 'b', 'c'], 10)).toEqual([['a', 'b', 'c']]);
    expect(pathspecBatches(['aaaa', 'bbbb', 'cc'], 10)).toEqual([['aaaa', 'bbbb'], ['cc']]);
    expect(pathspecBatches(['\u00e9\u00e9\u00e9', 'b'], 7)).toEqual([['\u00e9\u00e9\u00e9'], ['b']]); // bytes, each path with its separator
    expect(pathspecBatches(['longer than the most', 'b'], 7)).toEqual([['longer than the most'], ['b']]);
  });
});
