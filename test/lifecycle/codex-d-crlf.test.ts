// Codex review A4-10: a home publishes each file as git commits it. A working-tree file with CR line endings (a Windows
// checkout with core.autocrlf, which commits LF) would be hashed as CRLF and fetched as LF, so every consumer refused the
// release. The build refuses it instead, naming the file and the line-ending policy; with `text eol=lf` the same home
// builds, is tagged and syncs.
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
const PRODUCT_CRLF = '# Product (test input)\r\n\r\nA fixture product written on Windows.\r\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const consumerConfig = (home: object) =>
  JSON.stringify({ version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: {}, home }, null, 2) + '\n';

beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

async function homeWith(attributes: string | null): Promise<string> {
  const home = await copyFixture('basic');
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'config', 'core.autocrlf', 'true'); // a Windows checkout: CRLF in the tree, LF in the commit
  if (attributes !== null) write(home, '.gitattributes', attributes);
  write(home, 'PRODUCT.md', PRODUCT_CRLF);
  return home;
}

describe('a home file whose line endings git changes on commit (A4-10)', { timeout: 300_000 }, () => {
  it('is refused at build time, naming the file and the line-ending policy', async () => {
    const home = await homeWith(null);
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(/PRODUCT\.md[^]*text eol=lf/);
  });

  it('builds, tags and syncs once the home checks its files out with LF', async () => {
    const home = await homeWith('* text eol=lf\n');
    write(home, 'PRODUCT.md', PRODUCT_CRLF.replaceAll('\r\n', '\n'));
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
