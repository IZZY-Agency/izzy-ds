// Issue #25. Every repo, path, digest and padding below is a test input: the token fixture is the labelled basic fixture
// (test/fixtures/tokens/basic), the specs are test/fixtures/specs, and the padding is valid JSON whitespace (so only the
// size can refuse it).
// - U3-6: the home build's evidence (the committed tokens-dist/artifact.json, and every source file it lists) is read on
//   its descriptor, at most MAX_HOME_FILE_BYTES: one past it is refused by name, never read in full. Through runBuild,
//   the normal build entry, as the registry's cap is tested (test/build/oversized-evidence.test.ts).
// - U3-7: artifactTreeProblem's work is linear in the segments the paths hold, never in the square of a path's depth.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { ARTIFACT_PATH, artifactTreeProblem, type TreeWork } from '../../src/lifecycle/home/artifact.js';
import { MAX_HOME_FILE_BYTES } from '../../src/lifecycle/home/limits.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
async function home(): Promise<string> {
  isolateGit();
  const root = fs.realpathSync.native(await copyFixture('basic'));
  dirs.push(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
  fs.cpSync(path.resolve('test/fixtures/specs'), path.join(root, 'specs'), { recursive: true });
  return root;
}

describe('U3-6: the home build reads its evidence capped', { timeout: 120_000 }, () => {
  it('refuses a committed artifact past the cap, naming it', async () => {
    const root = await home();
    const config = await loadConfig(root);
    await runBuild(root, config, generators);
    const file = path.join(root, ...ARTIFACT_PATH.split('/'));
    expect(fs.existsSync(file)).toBe(true);
    fs.appendFileSync(file, Buffer.alloc(MAX_HOME_FILE_BYTES, 0x20)); // still valid JSON
    await expect(runBuild(root, config, generators)).rejects.toThrow(`${ARTIFACT_PATH} is larger than 16 MiB, past what izzy-ds reads; fix it or delete it`);
  });

  it('refuses a source file past the cap, naming it', async () => {
    const root = await home();
    const config = await loadConfig(root);
    const spec = path.join(root, 'specs', 'components', 'button.md');
    fs.appendFileSync(spec, Buffer.alloc(MAX_HOME_FILE_BYTES, 0x20));
    await expect(runBuild(root, config, generators)).rejects.toThrow(/^specs\/components\/button\.md is \d+ bytes; a consumer fetches a home file of at most 16 MiB$/);
  });
});

describe('U3-7: the tree check is linear in segments', () => {
  it('one 20,000-segment path costs about 20,000 steps, not 200 million', () => {
    const deep = `specs/${Array.from({ length: 20_000 }, () => 'a').join('/')}.md`;
    const work: TreeWork = { steps: 0 };
    expect(artifactTreeProblem([deep, 'specs/index.md'], work)).toBeNull();
    expect(work.steps).toBeGreaterThan(20_000);
    expect(work.steps).toBeLessThan(3 * 20_010);
  });

  it('still finds a file and a folder of one folded name at depth', () => {
    const stem = Array.from({ length: 5_000 }, () => 'a').join('/');
    expect(artifactTreeProblem([`specs/${stem}/Note.md`, `specs/${stem}/note.md/x.md`], { steps: 0 })).toEqual({
      path: `specs/${stem}/note.md/x.md`,
      reason: `needs a folder where specs/${stem}/Note.md is a file on a case-insensitive disk`,
    });
  });
});
