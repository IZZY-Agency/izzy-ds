// Issue #97 finding 1, end to end: a web consumer set up from a real local home passes its own `izzy-ds check` at the
// level its setup gives it, and at baseline. `init --scaffold --role consumer`, `adopt --home` and `sync` write a copy of
// the home's DESIGN.md and sidecar at the consumer's root, where impeccable's lookup finds them (consumerCopies); the web
// check judges drift against that copy and accepts it, and core:freshness:home-artifact fails a copy that differs from
// the pinned artifact by one byte, naming it and the sync to run.
// The commands are the real ones (initCommand, adoptCommand, applyCommand, checkCommand) with the real registered
// adapters; the apply's `run` steps (the package manager's install) go to a fake runner, and the project links the kit's
// node_modules, so the web tools resolve as they do in the repo and nothing reaches the network. Test inputs: the home is
// the basic token fixture with a PRODUCT.md written below, released as a git tag; the consumer is the web-install-react
// fixture (a React/Vite app without Storybook, see its README.md), holding its copy of the home's repository at
// HOME_URL, which its .gitignore leaves out.
import { cpSync, appendFileSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../../src/build/generators.js';
import { runBuild } from '../../../src/build/run-build.js';
import { REASON } from '../../../src/check/baseline.js';
import { adoptCommand } from '../../../src/cli/commands/adopt.js';
import { applyCommand } from '../../../src/cli/commands/apply.js';
import { checkCommand } from '../../../src/cli/commands/check.js';
import { initCommand } from '../../../src/cli/commands/init.js';
import { loadConfig } from '../../../src/core/config.js';
import { HOME_DIR } from '../../../src/core/layout.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { printedCli } from '../../../src/lifecycle/package.js';
import { tempDir } from '../../helpers/temp.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';
import { fakeRunner } from '../../lifecycle/helpers/apply-fixture.js';
import { git, isolateGit } from '../../support/git.js';
import { fakeIO } from '../../support/repo.js';

const HOME_URL = 'vendor/home'; // test input: where the consumer holds its copy of the home's repository
const TAG = 'izzy-ds-home@0.1.0'; // test input
const SETUP = { home: `${HOME_URL}#${TAG}`, prefix: 'fx', locales: 'en', sourceLocale: 'en', a11y: 'AA' }; // test inputs
const COPIES = ['DESIGN.md', '.impeccable/design.json'];
const SLOW = 600_000;
const noTTY = { isTTY: false, confirm: async () => '' };
const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));

interface Consumer {
  root: string;
  env: NodeJS.ProcessEnv;
}

let homeSrc: string;
beforeAll(async () => {
  isolateGit();
  homeSrc = await copyFixture('basic');
  writeFileSync(path.join(homeSrc, 'PRODUCT.md'), '# Product (test input)\n\nA fixture home for the consumer check test.\n');
  await runBuild(homeSrc, await loadConfig(homeSrc), generators);
  git(homeSrc, 'init', '-q', '-b', 'main');
  git(homeSrc, 'add', '-A');
  git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
  git(homeSrc, 'tag', TAG);
}, 120_000);
beforeEach(() => isolateGit());

function consumer(): Consumer {
  const root = realpathSync(tempDir('izzy-ds-consumer-check-'));
  cpSync(fixture('web-install-react'), root, { recursive: true });
  appendFileSync(path.join(root, '.gitignore'), `${HOME_URL}/\n`);
  cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  symlinkSync(realpathSync(path.join(packageRoot(), 'node_modules')), path.join(root, 'node_modules'), 'dir');
  git(root, 'init', '-q', '-b', 'main');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

const said = (io: { stdout: string[]; stderr: string[] }) => [...io.stdout, ...io.stderr].join('');
async function planned(c: Consumer, command: (io: ReturnType<typeof fakeIO>) => Promise<0 | 1 | 2>): Promise<void> {
  const io = fakeIO(c.root, c.env);
  expect(await command(io), said(io)).toBe(0);
}
async function applied(c: Consumer): Promise<void> {
  const io = fakeIO(c.root, c.env);
  expect(await applyCommand({}, io, { confirm: noTTY, runner: fakeRunner().runner }), said(io)).toBe(0);
}
async function checked(c: Consumer): Promise<{ code: number; out: string }> {
  const io = fakeIO(c.root, c.env);
  const code = await checkCommand({ tier: 'pr' }, io);
  return { code, out: said(io) };
}
const bytes = (c: Consumer, rel: string) => readFileSync(path.join(c.root, rel));

describe('a web consumer set up by init --scaffold --role consumer', { timeout: SLOW }, () => {
  let c: Consumer;
  beforeAll(async () => {
    isolateGit();
    c = consumer();
    await planned(c, (io) => initCommand({ scaffold: true, role: 'consumer', ...SETUP }, io));
    await applied(c);
  }, SLOW);

  it('holds the copies, and passes its check at the level its setup gave it (baseline, with the rendered gap)', async () => {
    for (const copy of COPIES) expect(bytes(c, copy)).toEqual(bytes(c, `${HOME_DIR}/${copy}`));
    expect((await loadConfig(c.root)).platforms.web).toMatchObject({ level: 'baseline', gaps: [expect.objectContaining({ unit: 'web:rendered:setup' })] });
    const r = await checked(c);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('design-md');
  });

  it.each(COPIES)('fails its check on the root copy %s edited by one byte, naming it and the sync to run', async (copy) => {
    const original = bytes(c, copy);
    const edited = Buffer.from(original);
    edited[edited.length - 2] ^= 0x01; // test input: one bit of one byte flipped
    writeFileSync(path.join(c.root, copy), edited);
    try {
      const r = await checked(c);
      expect(r.code, r.out).toBe(2); // an error unit: the check can't vouch for the mounted home
      const sync = `${await printedCli(c.root, '.', undefined, c.root)} sync`;
      expect(r.out).toContain(`core:freshness:home-artifact  1 file(s) of the mounted home don't match its artifact: ${copy}; run ${sync} to restore them (never edit them by hand)`);
    } finally {
      writeFileSync(path.join(c.root, copy), original);
    }
  });
});

describe('a web consumer set up by adopt --home', { timeout: SLOW }, () => {
  it('passes its check at observe, then, after adopt --baseline, at baseline with nothing of DESIGN.md baselined', async () => {
    isolateGit();
    const c = consumer();
    await planned(c, (io) => adoptCommand(SETUP, io));
    await applied(c);
    expect((await loadConfig(c.root)).platforms.web).toMatchObject({ level: 'observe', gaps: [expect.objectContaining({ unit: 'web:rendered:setup' })] });
    for (const copy of COPIES) expect(bytes(c, copy)).toEqual(bytes(c, `${HOME_DIR}/${copy}`));
    const atObserve = await checked(c);
    expect(atObserve.code, atObserve.out).toBe(0);
    expect(atObserve.out).not.toContain('design-md');

    const reason = 'Ana: adopting the web source as it is today'; // test input
    expect(reason).toMatch(REASON);
    await planned(c, (io) => adoptCommand({ baseline: true, reason }, io));
    await applied(c);
    expect((await loadConfig(c.root)).platforms.web).toMatchObject({ level: 'baseline' });
    expect(readFileSync(path.join(c.root, '.izzy-ds/baseline.json'), 'utf8')).not.toContain('design-md');
    const atBaseline = await checked(c);
    expect(atBaseline.code, atBaseline.out).toBe(0);
    expect(atBaseline.out).not.toContain('design-md');
  });
});
