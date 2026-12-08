// Issue #25, U3-6: the build's ownership evidence is read capped through the normal build entry. The registry the
// build finds on disk is read on its descriptor, at most MAX_HOME_FILE_BYTES: one past it is refused with a message,
// never read in full. The token fixture is the labelled basic fixture (test/fixtures/tokens/basic); the padding is a
// test input (valid JSON whitespace, so only the size can refuse it).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { BuildError, runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import type { Generator } from '../../src/core/seams.js';
import { MAX_HOME_FILE_BYTES } from '../../src/lifecycle/home/limits.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

describe('the registry evidence is read capped (#25 U3-6)', { timeout: 120_000 }, () => {
  it.each([['a build', undefined], ['the setup build', { allowDeletes: [] }]] as const)('%s refuses a registry past the cap, naming it', async (_name, opts) => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.writeFileSync(path.join(root, 'package.json'), '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
    const config = await loadConfig(root);
    await runBuild(root, config, generators);
    const file = path.join(root, REGISTRY_PATH);
    fs.appendFileSync(file, Buffer.alloc(MAX_HOME_FILE_BYTES, 0x20)); // still valid JSON
    const run = runBuild(root, config, generators, opts);
    await expect(run).rejects.toThrow(BuildError);
    await expect(run).rejects.toThrow(`${REGISTRY_PATH} is larger than 16 MiB`);
  });
});

// PR #47 review W15: the build checks the registry it would write against the same cap, before its first write, with
// the same wording as the read, so a build never publishes a registry the next build refuses. The generator is a test
// input: it gives a registry one byte past the cap (valid JSON whitespace) and one other output.
describe('the registry the build writes is checked against the cap first (W15)', { timeout: 120_000 }, () => {
  it('refuses a generated registry past the cap and writes nothing', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    const config = await loadConfig(root);
    const big: Generator = {
      name: 'oversized-registry (test input)',
      generate: async () => [
        { path: 'tokens-dist/other.txt', contents: 'x\n' },
        { path: REGISTRY_PATH, contents: `{}${' '.repeat(MAX_HOME_FILE_BYTES - 1)}` },
      ],
    };
    const run = runBuild(root, config, [big]);
    await expect(run).rejects.toThrow(BuildError);
    await expect(run).rejects.toThrow(`${REGISTRY_PATH} is larger than 16 MiB`);
    expect(fs.existsSync(path.join(root, REGISTRY_PATH))).toBe(false);
    expect(fs.existsSync(path.join(root, 'tokens-dist/other.txt'))).toBe(false);
  });
});
