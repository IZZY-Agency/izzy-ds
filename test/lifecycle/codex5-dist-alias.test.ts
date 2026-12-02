// Codex pass 5 U4-2. Invariant: a destination whose first segment is `tokens-dist` in another letter case (`Tokens-Dist/…`) is a path
// in tokens-dist/ on a case-insensitive checkout, so it is never treated as a destination outside tokens-dist/: the setup planner makes
// it a conflict, the run allowlist refuses it in `--only-write=`, and the approved plan's build refuses it before its
// first write, on every platform, each with its own message. No filesystem probing. The token fixture is the labelled
// basic fixture (test/fixtures/tokens/basic); the extra generator, its file and every other value are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { BuildError, runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import type { Generator } from '../../src/core/seams.js';
import { onlyWriteProblem } from '../../src/lifecycle/plan/run.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000;
const ALIAS = 'Tokens-Dist/messages/en-XA.json';
const HAND = '{ "greeting": "hand-maintained (test input)" }\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
// a generator that writes the catalog under a `Tokens-Dist/` spelling (test input)
const aliasGen: Generator = { name: 'test-dist-alias', generate: async () => [{ path: ALIAS, contents: '{ "greeting": "generated (test input)" }\n' }] };
const opts: SetupOptions = { createdAt: '2026-12-01T00:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'] };

async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = fs.realpathSync.native(await copyFixture('basic'));
  write(root, 'package.json', '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
  write(root, 'package-lock.json', '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n');
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
  write(root, 'tokens-dist/messages/en-XA.json', HAND);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

beforeEach(() => isolateGit());
afterEach(() => {
  const i = generators.indexOf(aliasGen);
  if (i !== -1) generators.splice(i, 1);
});

describe('U4-2: a Tokens-Dist/… destination is never a destination outside tokens-dist/', { timeout: SLOW }, () => {
  it('the run allowlist refuses it in --only-write=, with its own message', () => {
    for (const p of ['Tokens-Dist/messages/en-XA.json', 'TOKENS-DIST', 'tOkEnS-dIsT/x.css']) {
      expect(onlyWriteProblem(p)).toBe(`--only-write names ${JSON.stringify(p)}, whose first folder is tokens-dist in another letter case: a case-insensitive checkout takes it for a path in tokens-dist/`);
    }
    expect(onlyWriteProblem('distribution/x.css')).toBeNull();
    expect(onlyWriteProblem('docs/tokens-dist/x.css')).toBeNull();
  });

  it('the setup planner makes it a conflict and names no build write for it', async () => {
    const r = await home();
    generators.push(aliasGen);
    const plan = await planSetup(r.root, opts, { adapters: [lifecycleStub('web', { detect: true, installSteps: () => [] })], env: r.env });
    const conflict = plan.conflicts.find((c) => c.path === ALIAS);
    expect(conflict?.reason).toBe(
      `"${ALIAS}" has tokens-dist as its first folder in another letter case, which a case-insensitive checkout takes for tokens-dist/, so the setup plan's build can't name it as a destination outside tokens-dist/; spell that folder tokens-dist (lowercase), or move the destination out of it`,
    );
    expect(read(r.root, 'tokens-dist/messages/en-XA.json')).toBe(HAND);
  });

  it("the approved plan's build refuses it before its first write, even when --only-write names it", async () => {
    const r = await home();
    const config = await loadConfig(r.root);
    const before = fs.readdirSync(r.root, { recursive: true }).length;
    const err = await runBuild(r.root, config, [...generators, aliasGen], { allowDeletes: [], allowWrites: [ALIAS] }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BuildError);
    expect((err as BuildError).message).toBe(
      `"${ALIAS}" would be written by this build, but its first folder is tokens-dist in another letter case, which a case-insensitive checkout takes for tokens-dist/; spell that folder tokens-dist (lowercase) in the configuration that names it, then plan the setup again`,
    );
    expect(read(r.root, 'tokens-dist/messages/en-XA.json')).toBe(HAND);
    expect(fs.readdirSync(r.root, { recursive: true }).length).toBe(before);
  });
});
