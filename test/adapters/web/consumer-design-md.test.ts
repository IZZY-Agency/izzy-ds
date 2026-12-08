// Issue #97 finding 1, end to end: a web consumer set up from a real local home passes its own `izzy-ds check` at the
// level its setup gives it, and at baseline. `init --scaffold --role consumer`, `adopt --home` and `sync` write a copy of
// the home's DESIGN.md and sidecar at the consumer's root (and beside a package folder), where impeccable's lookup finds
// them (consumerCopies); the web check judges drift against that copy (a colour its palette lacks is a finding), and
// accepts a copy only when the same run verified it against the pinned artifact: a copy edited by one byte is an error
// unit in every selection (core:freshness:home-artifact when it runs, else web:source:design-md:<file>), naming the file
// and the steps that restore it, and adopt --baseline refuses to plan over it.
// This is an integration test with the tools preinstalled: it does not prove package installation, a lockfile change,
// the launcher resolving from a clean checkout, or the consumer resolving its dependencies on its own.
// The commands are the real ones (initCommand, adoptCommand, applyCommand, checkCommand) with the real registered
// adapters; the apply's `run` steps (the package manager's install) go to a fake runner, and the project links the kit's
// node_modules, so the web tools resolve as they do in the repo and nothing reaches the network. Test inputs: the home is
// the basic token fixture with a PRODUCT.md written below, released as a git tag; the consumer is the web-install-react
// fixture (a React/Vite app without Storybook, see its README.md), holding its copy of the home's repository at
// HOME_URL, which its .gitignore leaves out.
import { cpSync, appendFileSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../../src/build/generators.js';
import { runBuild } from '../../../src/build/run-build.js';
import { REASON } from '../../../src/check/baseline.js';
import { adoptCommand } from '../../../src/cli/commands/adopt.js';
import { applyCommand } from '../../../src/cli/commands/apply.js';
import { checkCommand, type CheckCliOptions } from '../../../src/cli/commands/check.js';
import { syncCommand } from '../../../src/cli/commands/sync.js';
import { initCommand } from '../../../src/cli/commands/init.js';
import { loadConfig } from '../../../src/core/config.js';
import { HOME_DIR } from '../../../src/core/layout.js';
import { hasLazyFetchFix } from '../../../src/lifecycle/home/git.js';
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
// Every consumer here syncs from a home that is a folder, which izzy-ds does only with a git that holds upload-pack's
// lazy-fetch fix (hasLazyFetchFix, CVE-2024-32004); with an older git the setup itself is refused. The web job's
// container ships such a git (2.43.0 in the Playwright Noble image), so there these suites are skipped; they run where
// the git is current: this file is also part of `npm test` on the Ubuntu runner, and of the minimum-Node job.
const LOCAL_HOME_GIT = hasLazyFetchFix(/git version (\S+)/.exec(git(import.meta.dirname, '--version'))?.[1] ?? '');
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

// `app`: the folder the React app sits in ('.' at the root; 'app' for a monorepo-like layout whose root holds only the
// home's copy and the app folder, review codex-1 F12's nested copies)
function consumer(app = '.'): Consumer {
  const root = realpathSync(tempDir('izzy-ds-consumer-check-'));
  const appDir = path.join(root, app);
  cpSync(fixture('web-install-react'), appDir, { recursive: true });
  if (app !== '.') rmSync(path.join(appDir, '.gitignore'), { force: true });
  appendFileSync(path.join(root, '.gitignore'), `${app === '.' ? '' : 'node_modules/\n'}${HOME_URL}/\n`);
  cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  symlinkSync(realpathSync(path.join(packageRoot(), 'node_modules')), path.join(appDir, 'node_modules'), 'dir');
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
async function checked(c: Consumer, opts: CheckCliOptions = { tier: 'pr' }): Promise<{ code: number; out: string }> {
  const io = fakeIO(c.root, c.env);
  const code = await checkCommand(opts, io);
  return { code, out: said(io) };
}
const bytes = (c: Consumer, rel: string) => readFileSync(path.join(c.root, rel));

describe.skipIf(!LOCAL_HOME_GIT)('a web consumer set up by init --scaffold --role consumer', { timeout: SLOW }, () => {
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

  // Review codex-1 F01: every selection the web source stage runs in vouches for a copy only when the run verified it,
  // so an edited copy is an error unit naming the file in each; F05: the way out it prints is the one that restores it.
  const SELECTIONS: [string, CheckCliOptions][] = [
    ['the whole check', { tier: 'pr' }],
    ['check --platform web', { tier: 'pr', platform: ['web'] }],
    ['check --stage source', { tier: 'pr', stage: ['source'] }],
    ['check --tier edit', { tier: 'edit', files: ['src/skip-link.css'] }],
  ];
  it.each(COPIES)('fails every selection on the root copy %s edited by one byte, naming it and what restores it', async (copy) => {
    const original = bytes(c, copy);
    const edited = Buffer.from(original);
    edited[edited.length - 2] ^= 0x01; // test input: one bit of one byte flipped
    writeFileSync(path.join(c.root, copy), edited);
    try {
      const sync = `${await printedCli(c.root, '.', undefined, c.root)} sync`;
      const way = `keep any text you need from ${copy} elsewhere, delete it, then run ${sync} and apply its plan (never edit them by hand)`;
      for (const [name, opts] of SELECTIONS) {
        const r = await checked(c, opts);
        expect(r.code, `${name}: ${r.out}`).toBe(2); // an error unit: the check can't vouch for the copy
        if (opts.stage === undefined && opts.tier === 'pr') {
          expect(r.out, name).toContain(`core:freshness:home-artifact  1 file(s) of the mounted home don't match its artifact: ${copy}; ${way}`);
          expect(r.out, name).not.toContain(`web:source:design-md:${copy}`); // reported once, by the home check
        } else {
          expect(r.out, name).toContain(`web:source:design-md:${copy}  ${copy} is a copy of the home's ${path.posix.basename(copy)} that this run can't vouch for: it doesn't match the pinned home's artifact; ${way}`);
        }
      }
    } finally {
      writeFileSync(path.join(c.root, copy), original);
    }
    // the same process, a later run: it reads the disk again (one verdict per run, never per process)
    const r = await checked(c, { tier: 'pr', stage: ['source'] });
    expect(r.code, r.out).toBe(0);
  });

  // Review codex-2 H05: copy integrity doesn't depend on target discovery or the file filter. The edit hook's own
  // command after editing the copy (`check --tier edit --files <copy>`: the copy matches no source glob, so the web
  // stage doesn't run) and a filter naming an unrelated file both fail on it.
  it.each(COPIES)('fails the edit hook check on the edited root copy %s, and a filter naming an unrelated file', async (copy) => {
    const original = bytes(c, copy);
    const edited = Buffer.from(original);
    edited[edited.length - 2] ^= 0x01; // test input: one bit of one byte flipped
    writeFileSync(path.join(c.root, copy), edited);
    try {
      for (const opts of [{ tier: 'edit', files: [copy] }, { tier: 'edit', files: ['README.md'] }, { tier: 'pr', stage: ['spec'] }] as CheckCliOptions[]) {
        const r = await checked(c, opts);
        expect(r.code, `${JSON.stringify(opts)}: ${r.out}`).toBe(2);
        expect(r.out).toContain(`web:source:design-md:${copy}  ${copy} is a copy of the home's ${path.posix.basename(copy)} that this run can't vouch for`);
      }
    } finally {
      writeFileSync(path.join(c.root, copy), original);
    }
    const r = await checked(c, { tier: 'edit', files: [copy] });
    expect(r.code, r.out).toBe(0);
  });

  // Review codex-2 H04: a copy the pinned artifact lists that isn't on disk is a restoration error in every selection,
  // the whole check's home-artifact error included; the web stage uses the `missing` verdict, not its own lookup.
  it.each(COPIES)('fails every selection on the root copy %s deleted, naming sync as the way back', async (copy) => {
    const original = bytes(c, copy);
    rmSync(path.join(c.root, copy));
    try {
      const sync = `${await printedCli(c.root, '.', undefined, c.root)} sync`;
      for (const opts of [{ tier: 'edit', files: [copy] }, { tier: 'pr', stage: ['source'] }] as CheckCliOptions[]) {
        const r = await checked(c, opts);
        expect(r.code, r.out).toBe(2);
        expect(r.out).toContain(`web:source:design-md:${copy}  ${copy} is missing, though the pinned home's artifact lists it; run ${sync} and apply its plan`);
      }
      const whole = await checked(c);
      expect(whole.code, whole.out).toBe(2);
      expect(whole.out).toContain(`core:freshness:home-artifact  1 file(s) of the mounted home don't match its artifact: ${copy}; run ${sync} to restore them`);
    } finally {
      writeFileSync(path.join(c.root, copy), original);
    }
  });

  // Review codex-2 H08: one bad copy is reported once, judged on the structured report (unit ids and rules): the whole
  // check gives the home check's error and no web/design-md-copy finding telling the developer to delete a file the kit wrote.
  it.each(COPIES)('reports the edited root copy %s once in the whole check: the core error, no copy finding', async (copy) => {
    const original = bytes(c, copy);
    appendFileSync(path.join(c.root, copy), copy.endsWith('.json') ? ' ' : '\nEdited by hand: test input.\n');
    type Report = { results: { unit: string; outcome: string; findings: { rule: string; file?: string }[] }[] };
    const reportOf = async (opts: CheckCliOptions): Promise<Report> => {
      const io = fakeIO(c.root, c.env);
      expect(await checkCommand({ ...opts, json: true }, io), said(io)).toBe(2);
      return JSON.parse(io.stdout.join('')) as Report;
    };
    // the units naming the copy, with their outcomes: one per run, never the home check's and the web stage's together
    const naming = (report: Report) =>
      report.results.filter((u) => u.unit === 'core:freshness:home-artifact' || u.unit.startsWith('web:source:design-md')).map((u) => [u.unit, u.outcome]);
    try {
      const whole = await reportOf({ tier: 'pr' });
      expect(naming(whole)).toEqual([['core:freshness:home-artifact', 'error']]);
      expect(whole.results.flatMap((u) => u.findings).filter((f) => f.rule === 'web/design-md-copy')).toEqual([]);
      for (const opts of [{ tier: 'pr', stage: ['source'] }, { tier: 'edit', files: [copy] }] as CheckCliOptions[]) {
        const report = await reportOf(opts);
        expect(naming(report), JSON.stringify(opts)).toEqual([[`web:source:design-md:${copy}`, 'error']]);
        expect(report.results.flatMap((u) => u.findings).filter((f) => f.rule === 'web/design-md-copy')).toEqual([]);
      }
    } finally {
      writeFileSync(path.join(c.root, copy), original);
    }
  });

  // Review codex-2 H05: the step runs only where a web stage reads the copies; a consumer with no web platform gains
  // nothing from it (the config edit is a test input, restored after).
  it('reports nothing new about an edited copy when the project has no web platform', async () => {
    const configPath = path.join(c.root, '.izzy-ds/config.json');
    const config = readFileSync(configPath, 'utf8');
    const original = bytes(c, 'DESIGN.md');
    const noWeb = JSON.parse(config) as { platforms: Record<string, unknown> };
    delete noWeb.platforms.web;
    writeFileSync(configPath, JSON.stringify(noWeb, null, 2));
    try {
      const before = await checked(c, { tier: 'edit', files: ['DESIGN.md'] });
      appendFileSync(path.join(c.root, 'DESIGN.md'), '\nEdited by hand: test input.\n');
      const after = await checked(c, { tier: 'edit', files: ['DESIGN.md'] });
      expect(after.code, after.out).toBe(before.code);
      expect(after.out).toBe(before.out);
      expect(after.out).not.toContain('design-md');
    } finally {
      writeFileSync(configPath, config);
      writeFileSync(path.join(c.root, 'DESIGN.md'), original);
    }
  });

  // review codex-1 F12: the drift check demonstrably runs on the synced copy: a colour the copy's palette holds passes,
  // one it doesn't is a design-system-color finding, which impeccable reports only from a DESIGN.md it loaded
  it('reports a colour the synced DESIGN.md does not hold, and not one it holds', async () => {
    const doc = readFileSync(path.join(c.root, 'DESIGN.md'), 'utf8');
    const held = /#[0-9a-fA-F]{6}\b/.exec(doc)![0];
    const off = '#ff00ff'; // test input: magenta, far from every colour of the basic fixture's palette
    expect(doc.toLowerCase()).not.toContain(off);
    const file = 'src/drift.css';
    try {
      writeFileSync(path.join(c.root, file), `/* Test input */\n.held {\n  color: ${held};\n}\n`);
      const ok = await checked(c, { tier: 'pr', stage: ['source'] });
      expect(ok.out).toContain(`web/registry-only  ${file}:3`); // the source stage read the file
      expect(ok.out).not.toContain('design-system-color'); // the raw hex still fails registry-only and stylelint
      writeFileSync(path.join(c.root, file), `/* Test input */\n.drift {\n  color: ${off};\n}\n`);
      const r = await checked(c, { tier: 'pr', stage: ['source'] });
      expect(r.out).toContain(`web/impeccable/design-system-color  ${file}:3  Color outside DESIGN.md: Undocumented color ${off} is outside DESIGN.md colors`);
    } finally {
      rmSync(path.join(c.root, file), { force: true });
    }
  });

  it('restores an edited copy by the steps its error prints: delete it, sync, apply; the next check passes', async () => {
    const copy = 'DESIGN.md';
    const original = bytes(c, copy);
    appendFileSync(path.join(c.root, copy), '\nEdited by hand: test input.\n');
    expect((await checked(c)).code).toBe(2);
    rmSync(path.join(c.root, copy));
    await planned(c, (io) => syncCommand({}, io));
    await applied(c);
    expect(bytes(c, copy)).toEqual(original);
    const r = await checked(c);
    expect(r.code, r.out).toBe(0);
  });
});

describe.skipIf(!LOCAL_HOME_GIT)('a web consumer set up by adopt --home', { timeout: SLOW }, () => {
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

// Review codex-1 F12: the copies beside a package folder (`app/DESIGN.md` and its sidecar, which impeccable's lookup finds
// before the root's) are verified like the root's: a tampered one is an error in a source-only check, and adopt
// --baseline refuses to plan over it.
describe.skipIf(!LOCAL_HOME_GIT)('a web consumer whose app is in a package folder, set up by adopt --home --package-dir app', { timeout: SLOW }, () => {
  it.each(COPIES)('fails check --stage source and refuses adopt --baseline on the nested copy app/%s edited by one byte', async (copy) => {
    isolateGit();
    const c = consumer('app');
    await planned(c, (io) => adoptCommand({ ...SETUP, packageDir: 'app' }, io));
    await applied(c);
    const nested = `app/${copy}`;
    expect(bytes(c, nested)).toEqual(bytes(c, `${HOME_DIR}/${copy}`));
    const clean = await checked(c, { tier: 'pr', stage: ['source'] });
    expect(clean.code, clean.out).toBe(0);
    const edited = Buffer.from(bytes(c, nested));
    edited[edited.length - 2] ^= 0x01; // test input: one bit of one byte flipped
    writeFileSync(path.join(c.root, nested), edited);
    const r = await checked(c, { tier: 'pr', stage: ['source'] });
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(`web:source:design-md:${nested}  ${nested} is a copy of the home's ${path.posix.basename(copy)} that this run can't vouch for: it doesn't match the pinned home's artifact`);
    const io = fakeIO(c.root, c.env);
    expect(await adoptCommand({ baseline: true, reason: 'Ana: test input' }, io), said(io)).toBe(2);
    expect(said(io)).toContain("the baseline can't be recorded while checks error: core:freshness:home-artifact");
    expect(readFileSync(path.join(c.root, '.izzy-ds/config.json'), 'utf8')).not.toContain('"baseline"');
  });
});
