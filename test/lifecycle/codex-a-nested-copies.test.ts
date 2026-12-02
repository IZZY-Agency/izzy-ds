// Codex review of PR #21, findings A1-4, A3-10, A4-3: with packageDir below the root, a later home release that changes
// DESIGN.md and the sidecar must replace the package-local copies (web/DESIGN.md, web/.impeccable/design.json) as it
// replaces the root ones, not stop the whole release at an "exists and differs" conflict. The home is a real git
// repository made in a temp folder from labelled test inputs (the basic token fixture, the fixture specs, the PRODUCT.md
// and the DESIGN.md prose written below), placed inside the consumer so the pin's URL is a relative path.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { CONFIG_PATH, loadConfig, type Config } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, homeArtifactCheck } from '../../src/lifecycle/home/artifact.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const HOME_URL = 'vendor/home'; // test input
const TAG = (v: string) => `izzy-ds-home@${v}`; // test input
const SIDECAR = '.impeccable/design.json';
const noTTY = { isTTY: false, confirm: async () => '' };
const write = (root: string, rel: string, data: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const bytes = (root: string, rel: string) => fs.readFileSync(path.join(root, rel));

let homeSrc: string;
const releases = new Map<string, { commit: string; digest: string; files: Record<string, Buffer> }>();
async function release(v: string): Promise<void> {
  await runBuild(homeSrc, await loadConfig(homeSrc), generators);
  git(homeSrc, 'add', '-A');
  git(homeSrc, 'commit', '-q', '-m', `release ${v} (test input)`);
  git(homeSrc, 'tag', TAG(v));
  const files = Object.fromEntries(['DESIGN.md', SIDECAR].map((p) => [p, bytes(homeSrc, p)]));
  releases.set(v, { commit: git(homeSrc, 'rev-parse', 'HEAD').trim(), digest: sha256(bytes(homeSrc, ARTIFACT_PATH)), files });
}

beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await release('0.1.0');
    // 0.2.0 changes the design: new DESIGN.md prose (build keeps it) and a new sidecar narrative (build keeps it too)
    write(homeSrc, 'DESIGN.md', `${bytes(homeSrc, 'DESIGN.md').toString('utf8')}\n## Release 0.2.0 (test input)\n\nA second design release.\n`);
    const sidecar = JSON.parse(bytes(homeSrc, SIDECAR).toString('utf8')) as Record<string, unknown>;
    write(homeSrc, SIDECAR, `${JSON.stringify({ ...sidecar, narrative: { summary: 'The second design release (test input).' } }, null, 2)}\n`);
    await release('0.2.0');
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => {
  isolateGit();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const checkCtx = (root: string, config: Config) =>
  ({ root, config, registry: null, specs: [], tier: 'pr', scope: { all: true } }) as unknown as Parameters<typeof homeArtifactCheck.run>[0];

describe('a later release replaces the copies beside packageDir (A1-4, A3-10, A4-3)', { timeout: 120_000 }, () => {
  it('syncs 0.1.0, then 0.2.0, which changes DESIGN.md and the sidecar, with packageDir web', async () => {
    const v1 = releases.get('0.1.0')!;
    const v2 = releases.get('0.2.0')!;
    expect(v2.files['DESIGN.md']).not.toEqual(v1.files['DESIGN.md']);
    expect(v2.files[SIDECAR]).not.toEqual(v1.files[SIDECAR]);

    const root = fs.realpathSync.native(tempDir('izzy-ds-codex-a-nested-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    const config = { version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', packageDir: 'web', core: { level: 'strict' }, platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } }, home: { url: HOME_URL, ref: TAG('0.1.0'), commit: v1.commit, digest: v1.digest } };
    write(root, CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const run = async (f: (io: ReturnType<typeof fakeIO>) => Promise<number>) => {
      const io = fakeIO(root, env);
      const code = await f(io);
      expect(io.stderr).toEqual([]);
      expect(code).toBe(0);
    };

    await run((io) => syncCommand({}, io));
    await run((io) => applyCommand({}, io, { confirm: noTTY }));
    expect(bytes(root, 'web/DESIGN.md')).toEqual(v1.files['DESIGN.md']);

    await run((io) => syncCommand({ ref: TAG('0.2.0') }, io));
    const plan = await readPlan(root);
    expect(plan.conflicts).toEqual([]);
    await run((io) => applyCommand({ yes: true }, io, { confirm: noTTY }));
    for (const at of ['DESIGN.md', 'web/DESIGN.md']) expect(bytes(root, at)).toEqual(v2.files['DESIGN.md']);
    for (const at of [SIDECAR, `web/${SIDECAR}`]) expect(bytes(root, at)).toEqual(v2.files[SIDECAR]);
    const after = await loadConfig(root);
    expect(after.home).toEqual(expect.objectContaining({ ref: TAG('0.2.0'), commit: v2.commit, digest: v2.digest }));
    expect(await homeArtifactCheck.run(checkCtx(root, after))).toEqual([expect.objectContaining({ outcome: 'pass' })]);
  });
});
