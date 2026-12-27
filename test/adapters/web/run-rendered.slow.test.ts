// The Playwright rendered pass (Plan 4 Task 12) on test/fixtures/web-static, whose pages are test inputs (its README
// labels each one). Needs `npm run build` first: the kit's spec resolves `izzy-ds/web/rendered` to dist through the
// package's self-reference (the fixture has no package.json). The fixture's server listens on its fixed port 4391.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, RenderConfig, Tier } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { impeccableBrowserEnv } from '../../../src/adapters/web/rendered/impeccable-browser.js';
import { runRendered, screenshotsComparable, sweepRuns } from '../../../src/adapters/web/rendered/run-rendered.js';
import { cliCommand } from '../../../src/lifecycle/package.js';
import { tempDir } from '../../helpers/temp.js';
import { acquirePortLock, answers, materializeKitFiles, PORT_WAIT_MS } from './helpers.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));
const PORT = 4391;
const BASE = `http://127.0.0.1:${PORT}`;
const cfg = (appearance: string, direction: 'ltr' | 'rtl', locale: string, textSize: 'default' | 'largest' = 'default'): RenderConfig =>
  ({ brand: 'fx', appearance, direction, textSize, locale });
const DARK_EN = cfg('dark', 'ltr', 'en'); // the fixture's default permutation (themes.default), ltr, the source locale
const DARK_PSEUDO_RTL = cfg('dark', 'rtl', 'en-XA');

async function ctxOf(tier: Tier, scope: CheckScope): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return {
    root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
    specs: (await loadSpecs(root)).specs, tier, scope,
  };
}
const unitOf = (results: CheckUnitResult[], id: string): CheckUnitResult => {
  const u = results.find((r) => r.unit === id);
  if (u === undefined) throw new Error(`no unit ${id} among ${results.map((r) => r.unit).join('\n')}`);
  return u;
};
const show = (results: CheckUnitResult[]) => JSON.stringify(results.map((r) => [r.unit, r.outcome, r.detail]), null, 1);

const routeId = (template: string, c: RenderConfig) => `web:rendered:route:${template}@${renderedUnitId('web', 'x', 'y', c).split('@')[1]}`;

// What runs here: the processes whose command line holds `needle`, and the Chromium processes left without a parent.
// A zombie (state Z) runs nothing: it has ended and holds no port, it is only not yet reaped. Where PID 1 reaps nothing
// (the Playwright CI image under GitHub Actions runs `tail -f /dev/null` as PID 1), the helpers Chromium and Playwright's
// workers leave stay zombies for good, and only their parent could reap them, never izzy-ds (round 3, CI). So zombies are
// left out; izzy-ds's own children, which it does reap, are checked by pid where it matters.
const commands = (): { pid: number; ppid: number; command: string }[] =>
  execFileSync('ps', ['-axo', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' }).split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    return m && !m[3]!.startsWith('Z') ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[4]! }] : [];
  });
const pgidOf = (pid: number): number | null => {
  try {
    const out = execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return out === '' ? null : Number(out);
  } catch {
    return null; // gone
  }
};
const running = (needle: string) => commands().filter((c) => c.command.includes(needle) && c.pid !== process.pid).map((c) => c.command);
const orphanBrowsers = () =>
  new Set(commands().filter((c) => c.ppid === 1 && /chrome-headless-shell|Chrome for Testing|chromium/i.test(c.command)).map((c) => c.pid));

// impeccable's own browser lookup finds nothing in this file's runs, as on the Playwright CI image: no
// IMPECCABLE_BROWSER, and the two variables impeccable 4.7.0 also honours name a missing file (test inputs). So its
// URL scan works only with the browser the rendered stage hands it, Playwright's own.
const LOOKUP = ['IMPECCABLE_BROWSER', 'CHROME_PATH', 'PUPPETEER_EXECUTABLE_PATH'] as const;
const savedEnv = Object.fromEntries(LOOKUP.map((k) => [k, process.env[k]]));
const MISSING_BROWSER = '/nonexistent/izzy-ds-test-input/chrome';

let release: (() => void) | undefined;
let pr: CheckUnitResult[]; // pr tier, scope.all: Button's states and both routes

beforeAll(async () => {
  delete process.env.IMPECCABLE_BROWSER;
  process.env.CHROME_PATH = MISSING_BROWSER;
  process.env.PUPPETEER_EXECUTABLE_PATH = MISSING_BROWSER;
  release = await acquirePortLock(PORT, PORT_WAIT_MS);
  if (await answers(BASE)) throw new Error(`${BASE} already answers: another process holds the fixture's port ${PORT}`);
  materializeKitFiles(root);
  pr = await runRendered(await ctxOf('pr', { all: true }));
}, PORT_WAIT_MS);
afterAll(() => {
  release?.();
  for (const k of LOOKUP) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('runRendered on web-static (pr, scope.all)', () => {
  it('runs without a setup error', () => {
    expect(pr.filter((r) => r.outcome === 'error'), show(pr)).toEqual([]);
  });

  it.each(['#reflow', '#text-spacing'])('judges every state and route in the default look, each in a unit of its own (issues #125, #126): %s', (check) => {
    const own = pr.filter((r) => r.unit.endsWith(check));
    expect(own.map((r) => r.unit.replace(check, '')).sort()).toEqual(
      pr.filter((r) => r.unit.endsWith(`@${renderedUnitId('web', 'x', 'y', DARK_EN).split('@')[1]}#screenshot`)).map((r) => r.unit.replace('#screenshot', '')).sort());
    expect(own.length).toBeGreaterThan(1);
    expect(own.filter((r) => r.outcome !== 'pass'), show(own)).toEqual([]);
  });

  it('runs axe at 320 px on every state in the default look, and on no route (issue #270)', () => {
    const own = pr.filter((r) => r.unit.endsWith('#axe-320'));
    expect(own.map((r) => r.unit.replace('#axe-320', '')).sort()).toEqual(
      pr.filter((r) => r.unit.endsWith('#reflow') && !r.unit.startsWith('web:rendered:route:')).map((r) => r.unit.replace('#reflow', '')).sort());
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((r) => r.outcome !== 'pass'), show(own)).toEqual([]);
  });

  it("impeccable ran with Playwright's browser: its findings sit on the projection units", () => {
    expect(pr.some((r) => r.unit === 'web:rendered:impeccable'), show(pr)).toBe(false);
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'disabled', cfg('light', 'ltr', 'en'))); // the projection, fx/light
    expect(u.findings.filter((f) => f.rule === 'web/impeccable/low-contrast').map((f) => f.render!.element), show([u])).toEqual(['p']);
  });

  it('impeccableBrowserEnv names the executable Playwright itself launches for headless chromium', async () => {
    const server = await chromium.launchServer();
    let launched: string;
    try {
      launched = server.process().spawnfile;
    } finally {
      await server.close();
    }
    expect(await impeccableBrowserEnv(root, process.env)).toEqual({
      env: { IMPECCABLE_BROWSER: launched, PUPPETEER_DANGEROUS_NO_SANDBOX: 'true' },
    });
    expect(existsSync(launched)).toBe(true);
  }, 120_000);

  it('axe fails Button/disabled', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'disabled', DARK_EN));
    expect(u.outcome, show([u])).toBe('fail');
    const contrast = u.findings.filter((f) => f.rule === 'web/axe/color-contrast');
    expect(contrast.length).toBeGreaterThan(0);
    for (const f of contrast) {
      expect(f).toMatchObject({ scope: 'web', stage: 'rendered', render: { component: 'Button', state: 'disabled', config: DARK_EN } });
      expect(typeof f.render!.element).toBe('string');
      expect(f.render!.element).not.toBe('');
      expect(f.render!.check).toBeUndefined();
    }
  });

  it('pseudo flags the hard-coded test string on Button/default at (rtl, en-XA)', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    expect(u.outcome, show([u])).toBe('fail');
    const hard = u.findings.filter((f) => f.rule === 'web/hard-coded-string');
    expect(hard).toContainEqual(expect.objectContaining({
      snippet: 'Hard-coded test input',
      render: { component: 'Button', state: 'default', config: DARK_PSEUDO_RTL, element: 'body > main:nth-of-type(1) > p:nth-of-type(1)' },
    }));
    // the page's <title> is plain English at en-XA too, so it is flagged as well (a real hard-coded string)
    expect(hard.map((f) => [f.snippet, f.render!.element]).sort()).toEqual([
      ['Button default', 'title'],
      ['Hard-coded test input', 'body > main:nth-of-type(1) > p:nth-of-type(1)'],
    ]);
  });

  it('translate="no" and digits are exempt', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    const snippets = u.findings.map((f) => f.snippet ?? '');
    expect(snippets).not.toContain('EN');
    expect(snippets).not.toContain('2026');
    expect(snippets.some((s) => s.includes('FAKE DATA'))).toBe(false); // the banner is translate="no"
  });

  it('markup splitting a pseudo string is not flagged', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    const snippets = u.findings.map((f) => f.snippet ?? '');
    expect(snippets.filter((s) => /[ŵĤ⟦⟧]/.test(s))).toEqual([]);
  });

  it('an unwired route is not-run, once per page', () => {
    for (const c of [DARK_PSEUDO_RTL, cfg('dark', 'rtl', 'en-XA', 'largest'), cfg('dark', 'ltr', 'en-XA'), cfg('light', 'rtl', 'en-XA')]) {
      const u = unitOf(pr, `web:rendered:route:/{locale}/unwired/@${renderedUnitId('web', 'x', 'y', c).split('@')[1]}`);
      expect(u.outcome, show([u])).toBe('not-run');
      expect(u.findings).toEqual([]);
      expect(u.detail).toContain('pseudo-locale not loaded on this page');
      expect(u.requires).toBeUndefined();
    }
  });

  it('scope.all adds the route units; every route finding names its template and the state "route"', () => {
    const list = pr.filter((r) => r.unit.startsWith('web:rendered:route:/{locale}/list/@'));
    expect(list.length).toBeGreaterThan(0);
    const routeFindings = pr.filter((r) => r.unit.startsWith('web:rendered:route:')).flatMap((r) => r.findings);
    expect(routeFindings.length).toBeGreaterThan(0); // the list page's <title> is plain English at en-XA
    for (const f of routeFindings) {
      expect(['/{locale}/list/', '/{locale}/unwired/']).toContain(f.render!.component);
      expect(f.render!.state).toBe('route');
    }
    // a route's screenshot is its own unit, the same id + '#screenshot'
    expect(pr.some((r) => r.unit === `${list[0]!.unit.split('#')[0]}#screenshot`)).toBe(true);
  });

  it('looping animations: the badge fails; the spinner in role="status" and the three-iteration entrance pass', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_EN));
    const loops = u.findings.filter((f) => f.rule === 'web/looping-animation');
    expect(loops, show([u])).toEqual([expect.objectContaining({
      render: { component: 'Button', state: 'default', config: DARK_EN, element: 'body > main:nth-of-type(1) > span:nth-of-type(1)' },
    })]);
    expect(loops[0]!.message).toContain('loops "pulse" forever');
    // the check runs at that one configuration only
    const elsewhere = pr.filter((r) => r.unit !== u.unit).flatMap((r) => r.findings).filter((f) => f.rule === 'web/looping-animation');
    expect(elsewhere).toEqual([]);
  });

  it('there is no forced-colours unit at pr either', () => {
    expect(pr.filter((r) => r.unit.endsWith('#forced-colors'))).toEqual([]);
  });

  it.skipIf(process.platform === 'linux')('off linux, the screenshot units are not-run, for CI only', () => {
    expect(screenshotsComparable(process.platform)).toBe(false);
    const shots = pr.filter((r) => r.unit.endsWith('#screenshot'));
    expect(shots.length).toBe(2 * 9 + 2 * 9); // two states and two routes, nine pr configurations each
    for (const u of shots) {
      expect(u).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: 'screenshots compare only on linux (the pinned CI image)', findings: [] });
    }
    // axe and the pseudo-locale checks still ran locally, on the component units
    expect(unitOf(pr, renderedUnitId('web', 'Button', 'disabled', DARK_EN)).outcome).toBe('fail');
  });

  it('the server is stopped: nothing listens on the fixture port afterwards', async () => {
    expect(await answers(BASE)).toBe(false);
  });
});

describe('runRendered, other scopes and tiers', () => {
  it('scope.components [] with scope.files [] gives no units', async () => {
    expect(await runRendered(await ctxOf('pr', { all: false, files: [], components: [] }))).toEqual([]);
  });

  it('nightly judges no unit under forced colours (PR #60), and errs nowhere', async () => {
    const nightly = await runRendered(await ctxOf('nightly', { all: false, files: [], components: ['Button'] }));
    expect(nightly.filter((r) => r.outcome === 'error'), show(nightly)).toEqual([]);
    expect(nightly.filter((r) => r.unit.endsWith('#forced-colors'))).toEqual([]);
    expect(nightly.some((r) => r.unit === renderedUnitId('web', 'Button', 'default', DARK_EN))).toBe(true);
    // no route units without scope.files
    expect(nightly.some((r) => r.unit.startsWith('web:rendered:route:'))).toBe(false);
    expect(await answers(BASE)).toBe(false);
  }, 900_000);

  it("a page that never finishes loading is an error unit with Playwright's message; the run finishes, nothing is left", async () => {
    const before = orphanBrowsers();
    const ctx = await ctxOf('pr', { all: false, files: ['site/en/slow/index.html'], components: [] });
    // test input: the fixture's slow route (README), which no config route lists
    const results = await runRendered({ ...ctx, options: { ...ctx.options, rendered: { ...ctx.options.rendered!, routes: ['/{locale}/slow/'] } } });
    for (const c of [DARK_PSEUDO_RTL, cfg('light', 'rtl', 'en-XA', 'largest'), cfg('dark', 'ltr', 'en-XA')]) {
      const u = unitOf(results, routeId('/{locale}/slow/', c));
      expect(u.outcome, show([u])).toBe('error');
      expect(u.detail).toContain('Test timeout of 30000ms exceeded');
      expect(u.findings).toEqual([]);
    }
    // the en page loads: its unit at the motion configuration passed
    expect(unitOf(results, routeId('/{locale}/slow/', DARK_EN)).outcome, show(results)).toBe('pass');
    expect(results.some((r) => r.unit === 'web:rendered:setup')).toBe(false);
    // nothing listens on the port, no server or runner runs, and no browser was left without its parent
    expect(await answers(BASE)).toBe(false);
    expect(running(`serve.mjs ${PORT}`)).toEqual([]);
    expect(running(path.join(root, '.izzy-ds/web/playwright.config.mjs'))).toEqual([]);
    let left: number[] = [];
    for (let i = 0; i < 20; i++) {
      left = [...orphanBrowsers()].filter((pid) => !before.has(pid));
      if (left.length === 0) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(left).toEqual([]);
  }, 600_000);

  // Round 2, row 3. A stop signal reaches izzy-ds only: the runner, the server and the browsers lead their own process
  // groups. The child's TMPDIR is a fresh folder, so the browsers of this run are the ones whose command line holds it
  // (their --user-data-dir); the runner's group is read while it runs; the server is the one with this run's marker.
  // Stopped when the runner has just started (before any browser, so only the runner's own tracking ends it), and with a
  // browser up (so the runner's SIGTERM closes the browsers it leads).
  it.each(['runner', 'browser'] as const)("a stop signal, once the %s is up, ends the stage's processes: nothing answers on the port, no runner, server or browser of the run is left", async (upTo) => {
    const tmp = tempDir('izzy-ds-rendered-stop-');
    const marker = `izzy-ds-test-input-${process.pid}-${Date.now()}`;
    // the run's Playwright config lives in its own run folder (Codex review of PR #29, F05): the runner's command line names it
    const configPath = path.join(root, '.izzy-ds/cache/web/runs/');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'rendered-child.mjs'), root, marker], {
      env: { ...process.env, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const ps = () => commands().map((c) => ({ ...c, pgid: pgidOf(c.pid) }));
    let runnerGroup: number | null = null;
    const ofRun = () => ps().filter((c) => c.pid !== process.pid && c.pid !== child.pid &&
      (c.command.includes(marker) || c.command.includes(tmp) || (runnerGroup !== null && c.pgid === runnerGroup)));
    try {
      // until plan.json exists, the runner runs and a browser of this run is up
      for (let i = 0; i < 240; i++) {
        const runner = commands().find((c) => c.command.includes(configPath) && c.command.includes('playwright.config.mjs') && c.pid !== process.pid);
        if (runner !== undefined) runnerGroup = pgidOf(runner.pid);
        if (runnerGroup !== null && (upTo === 'runner' || commands().some((c) => c.command.includes(tmp) && /headless-shell|Chrome/.test(c.command)))) break;
        await sleep(250);
      }
      expect(runnerGroup, stderr).not.toBeNull();
      expect(commands().some((c) => c.command.includes(marker)), 'the server of this run is up').toBe(true);
      child.kill('SIGINT');
      const end = await Promise.race([exited, sleep(30_000).then(() => null)]);
      expect(end, 'izzy-ds stopped within 30 s').not.toBeNull();
      expect(end!.signal).toBe('SIGINT'); // the signal re-raised once its processes are gone
      // izzy-ds re-raises the signal only once its processes are gone: a moment for the kernel to reap the browsers' helpers
      let left = ofRun();
      for (let i = 0; i < 10 && left.length > 0; i++) {
        await sleep(300);
        left = ofRun();
      }
      expect(left.map((c) => c.command)).toEqual([]);
      expect(await answers(BASE)).toBe(false);
      // a run stopped before its `finally` may leave its run folder; the next run's sweep removes it (its process is gone)
      await sweepRuns(root);
      const runs = path.join(root, '.izzy-ds/cache/web/runs');
      expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
    } finally {
      // whatever a failure left: this run's processes only
      child.kill('SIGKILL');
      for (const c of ofRun()) {
        try {
          process.kill(c.pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, 300_000);

  // Round 3, finding 2. A runner waiting in page.goto on a page whose main thread is busy writes nothing and needs no
  // request answered, so neither a broken pipe nor the server's exit ends it: only izzy-ds's SIGTERM to its group does.
  // So the runner must be gone the moment izzy-ds has exited, before any pipe could tell it.
  it('a stop signal while the runner waits on a busy page ends the runner before izzy-ds exits', async () => {
    const tmp = tempDir('izzy-ds-rendered-stop-');
    const marker = `izzy-ds-test-input-${process.pid}-${Date.now()}`;
    // the run's Playwright config lives in its own run folder (Codex review of PR #29, F05): the runner's command line names it
    const configPath = path.join(root, '.izzy-ds/cache/web/runs/');
    // test input: the fixture's busy route (README), which no config route lists
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'rendered-child.mjs'), root, marker, JSON.stringify(['/{locale}/busy/'])], {
      env: { ...process.env, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let runnerGroup: number | null = null;
    const ofRun = () => commands().map((c) => ({ ...c, pgid: pgidOf(c.pid) })).filter((c) => c.pid !== process.pid && c.pid !== child.pid &&
      (c.command.includes(marker) || c.command.includes(tmp) || (runnerGroup !== null && c.pgid === runnerGroup)));
    try {
      // until plan.json exists, the runner runs and a browser of this run is up; then a moment for page.goto to begin
      let runner: { pid: number; command: string } | undefined;
      for (let i = 0; i < 240; i++) {
        runner = commands().find((c) => c.command.includes(configPath) && c.command.includes('playwright.config.mjs') && c.pid !== process.pid);
        if (runner !== undefined && commands().some((c) => c.command.includes(tmp) && /headless-shell|Chrome/.test(c.command))) break;
        await sleep(250);
      }
      expect(runner, stderr).toBeDefined();
      runnerGroup = pgidOf(runner!.pid);
      await sleep(2000);
      expect(alive(runner!.pid), 'the runner still waits on the busy page').toBe(true);
      child.kill('SIGINT');
      const end = await Promise.race([exited, sleep(30_000).then(() => null)]);
      expect(end, 'izzy-ds stopped within 30 s').not.toBeNull();
      // at once, no waiting for pipes: the runner, and any process naming this run's kit config, is gone
      expect(alive(runner!.pid), 'the runner outlived izzy-ds').toBe(false);
      expect(running(configPath)).toEqual([]);
      expect(end!.signal).toBe('SIGINT');
      // the browsers it led close on its SIGTERM: a moment for the kernel to reap their helpers
      let left = ofRun();
      for (let i = 0; i < 10 && left.length > 0; i++) {
        await sleep(300);
        left = ofRun();
      }
      expect(left.map((c) => c.command)).toEqual([]);
      expect(await answers(BASE)).toBe(false);
      // a run stopped before its `finally` may leave its run folder; the next run's sweep removes it (its process is gone)
      await sweepRuns(root);
      const runs = path.join(root, '.izzy-ds/cache/web/runs');
      expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
    } finally {
      child.kill('SIGKILL');
      for (const c of ofRun()) {
        try {
          process.kill(c.pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, 300_000);

  it.runIf(process.platform === 'linux')('screenshots: missing first, written by an update run, then they match', async () => {
    const shots = path.join(root, '.izzy-ds/web/screenshots');
    rmSync(shots, { recursive: true, force: true });
    try {
      const scope: CheckScope = { all: false, files: [], components: ['Button'] };
      // PR #37 review G10: the run's own findings, from a working folder that isn't the root, name the stored repair
      // command (cliCommand's form, no --root, no checkout path), so moving the checkout or running from elsewhere
      // never changes the bytes check stores
      const away = realpathSync(tempDir('izzy-ds-away-'));
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(away);
      let first: CheckUnitResult[];
      try {
        first = await runRendered(await ctxOf('pr', scope));
      } finally {
        cwd.mockRestore();
      }
      const stored = `${await cliCommand(root, '.')} web update-screenshots`;
      const firstShots = first.filter((r) => r.unit.endsWith('#screenshot'));
      expect(firstShots.length).toBe(2 * 9);
      for (const u of firstShots) {
        expect(u.outcome, show([u])).toBe('fail');
        expect(u.findings.map((f) => [f.rule, f.render!.check])).toEqual([['web/screenshot-missing', 'screenshot']]);
        expect(typeof u.findings[0]!.snippet).toBe('string');
        expect(u.findings[0]!.message).toBe(`no committed screenshot ${u.findings[0]!.snippet}.png; run ${stored} on linux (the pinned CI image) and commit it`);
        expect(u.findings[0]!.message).not.toContain(root);
      }
      await runRendered(await ctxOf('pr', scope), { update: true });
      expect(existsSync(shots)).toBe(true);
      const next = await runRendered(await ctxOf('pr', scope));
      for (const u of next.filter((r) => r.unit.endsWith('#screenshot'))) expect(u.outcome, show([u])).toBe('pass');
    } finally {
      rmSync(shots, { recursive: true, force: true });
    }
  }, 1_800_000);
});
