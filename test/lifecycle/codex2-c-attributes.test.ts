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
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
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

  it('builds, tags and syncs once the attribute is unset', async () => {
    const home = await identHome();
    write(home, '.gitattributes', '*.md ident\nPRODUCT.md -ident\n');
    await runBuild(home, await loadConfig(home), generators);
    git(home, 'add', '-A');
    git(home, 'commit', '-q', '-m', 'release (test input)');
    git(home, 'tag', TAG);
    const digest = sha256(fs.readFileSync(path.join(home, ARTIFACT_PATH)));
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(home, path.join(root, HOME_URL), { recursive: true });
    write(root, CONFIG_PATH, consumerConfig({ url: HOME_URL, ref: TAG, commit: git(home, 'rev-parse', 'HEAD').trim(), digest }));
    const io = fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
    expect([await syncCommand({}, io), io.stderr]).toEqual([0, []]);
  });
});
