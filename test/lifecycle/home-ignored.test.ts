// Review 1 H03. Invariant: every file the kit expects a consumer to commit is checked against git's ignore rules, not
// only what the local generators write: the mounted home (`.izzy-ds/home/tokens-dist/artifact.json` and every file it
// lists under `.izzy-ds/home/`) and the copies sync places outside the mirror (consumerCopies: PRODUCT.md, DESIGN.md,
// the sidecar). One batch, from the same list the home-artifact check verifies. A consumer whose `.gitignore` says
// `tokens-dist/` (a pattern that matches at any depth) used to pass locally and lose the home on the next checkout.
// The home is a real git repository made in a temp folder from labelled test inputs (the basic token fixture, the
// fixture specs, the PRODUCT.md written below), placed inside the consumer so the pin's URL is a relative path.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { HOME_DIR, OUTPUT_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, homeArtifactCheck } from '../../src/lifecycle/home/artifact.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const HOME_URL = 'vendor/home'; // test input
const TAG = 'izzy-ds-home@0.1.0'; // test input
const noTTY = { isTTY: false, confirm: async () => '' };
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

let homeSrc: string;
let commit: string;
let digest: string;
beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
    git(homeSrc, 'tag', TAG);
    commit = git(homeSrc, 'rev-parse', 'HEAD').trim();
    digest = sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH)));
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

// A consumer synced from the home, made a git repository with `ignore` as its .gitignore (test input).
async function consumer(ignore: string): Promise<string> {
  const root = fs.realpathSync.native(tempDir('izzy-ds-home-ignored-'));
  fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  const config = { version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', packageDir: '.', core: { level: 'strict' }, platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } }, home: { url: HOME_URL, ref: TAG, commit, digest } };
  write(root, CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
  const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
  for (const f of [(io: ReturnType<typeof fakeIO>) => syncCommand({}, io), (io: ReturnType<typeof fakeIO>) => applyCommand({}, io, { confirm: noTTY })]) {
    const io = fakeIO(root, env);
    expect(await f(io)).toBe(0);
  }
  git(root, 'init', '-q', '-b', 'main');
  write(root, '.gitignore', ignore);
  return root;
}
const run = async (root: string) =>
  homeArtifactCheck.run({ root, config: await loadConfig(root), registry: null, specs: [], tier: 'pr', scope: { all: true } } as unknown as Parameters<typeof homeArtifactCheck.run>[0]);
const ignoredMessage = (rel: string, rule: string) =>
  `${rel} is ignored by git (${rule}), so it can't be committed and CI's freshness check never sees it; change that rule so git no longer ignores ${rel}, then commit it`;

describe('H03: the home-artifact check fails a file of the mounted home, or a copy of it, that git ignores', { timeout: 120_000 }, () => {
  it("a consumer that ignores tokens-dist/ at any depth: each mirrored file under it is a core/ignored-output finding", async () => {
    const root = await consumer('# a project rule (test input)\ntokens-dist/\n');
    const units = await run(root);
    expect(units).toHaveLength(1);
    expect(units[0]!.outcome).toBe('fail');
    const files = units[0]!.findings.map((f) => f.file);
    expect(files).toContain(`${HOME_DIR}/${ARTIFACT_PATH}`);
    expect(files).toContain(`${HOME_DIR}/${OUTPUT_DIR}/registry.json`);
    expect(files.every((f) => f !== undefined && f.startsWith(`${HOME_DIR}/${OUTPUT_DIR}/`))).toBe(true);
    expect(units[0]!.findings[0]).toEqual({
      rule: 'core/ignored-output',
      scope: 'core',
      stage: 'freshness',
      file: files[0],
      message: ignoredMessage(files[0]!, '.gitignore:2: tokens-dist/'),
    });
  });

  it('a copy sync places outside the mirror (DESIGN.md) that git ignores is a finding too', async () => {
    const root = await consumer('/DESIGN.md\n');
    const units = await run(root);
    expect(units).toEqual([
      expect.objectContaining({
        outcome: 'fail',
        findings: [{ rule: 'core/ignored-output', scope: 'core', stage: 'freshness', file: 'DESIGN.md', message: ignoredMessage('DESIGN.md', '.gitignore:1: /DESIGN.md') }],
      }),
    ]);
  });

  it('nothing ignored, or the ignored files tracked: pass, as before', async () => {
    expect(await run(await consumer('node_modules\n'))).toEqual([expect.objectContaining({ outcome: 'pass', findings: [] })]);
    const root = await consumer('tokens-dist/\n');
    git(root, 'add', '-f', HOME_DIR);
    expect(await run(root)).toEqual([expect.objectContaining({ outcome: 'pass', findings: [] })]);
  });
});
