// Codex review A4-11: the home build refuses a release no consumer can install, with the offending path, using the
// consumer's own rules: a mounted path the plan engine refuses (`Maße.md`: its case fold differs from its lowercase), a
// file past the fetch's 16 MiB, files past its 32 MiB together.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { MAX_HOME_FILE_BYTES } from '../../src/lifecycle/home/git.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const SPEC = fs.readFileSync(path.resolve('test/fixtures/specs/components/button.md'), 'utf8'); // a real fixture spec

beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

async function home(files: Record<string, string>): Promise<string> {
  const root = await copyFixture('basic');
  git(root, 'init', '-q', '-b', 'main');
  write(root, 'PRODUCT.md', '# Product (test input)\n');
  for (const [p, t] of Object.entries(files)) write(root, p, t);
  return root;
}
const build = async (root: string) => runBuild(root, await loadConfig(root), generators);

describe('the home build checks what a consumer can install (A4-11)', { timeout: 300_000 }, () => {
  it('refuses a spec whose mounted path the plan engine refuses', async () => {
    const root = await home({ 'specs/foundations/Maße.md': SPEC }); // test input: ß folds to ss
    await expect(build(root)).rejects.toThrow(/specs\/foundations\/Maße\.md[^]*consumer/);
  });

  it('refuses a PRODUCT.md over the 16 MiB a consumer fetches', async () => {
    const root = await home({ 'PRODUCT.md': `# Product (test input)\n${'a'.repeat(MAX_HOME_FILE_BYTES)}\n` });
    await expect(build(root)).rejects.toThrow(/PRODUCT\.md[^]*16 MiB/);
  });

  it('refuses files past the 32 MiB a consumer fetches together', async () => {
    const big = (n: number) => `${SPEC}\n<!-- ${'a'.repeat(11 * 1024 * 1024)} ${n} (test input) -->\n`;
    const root = await home({ 'specs/components/a.md': big(1), 'specs/components/b.md': big(2), 'specs/components/c.md': big(3) });
    await expect(build(root)).rejects.toThrow(/past 33554432 bytes together/);
  });
});
