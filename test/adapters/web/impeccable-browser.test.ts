// impeccable's URL scan in the rendered stage uses Playwright's own headless chromium (Plan 4 Task 12, controller
// ruling on concern 1), unless the user's environment names a browser in IMPECCABLE_BROWSER, which wins.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { impeccableBrowserEnv } from '../../../src/adapters/web/rendered/impeccable-browser.js';
import { classifyProject } from '../../../src/adapters/web/project.js';
import { kitWebFiles } from '../../../src/adapters/web/kit-files.js';
import { runImpeccable } from '../../../src/adapters/web/source/impeccable-run.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';
import { STORED_CLI as CLI } from '../../lifecycle/helpers/printed.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const MISSING = '/nonexistent/izzy-ds-test-input/chrome'; // test input: a browser path that names no file

// test input: a project whose @playwright/test is a stand-in. Its chromium is a named export only (its default export
// has none), it logs its pid and launchServer's options, and in 'hang' mode it never starts: it notes a SIGTERM, then
// exits.
const FAKE = `import { appendFileSync } from 'node:fs';
const log = (s) => appendFileSync(process.env.FAKE_PLAYWRIGHT_LOG, s + '\\n');
export const chromium = {
  async launchServer(options) {
    log('pid ' + process.pid);
    log('options ' + JSON.stringify(options ?? null));
    if (process.env.FAKE_PLAYWRIGHT_MODE === 'hang') {
      process.on('SIGTERM', () => { log('SIGTERM'); process.exit(0); });
      setInterval(() => {}, 1000);
      return new Promise(() => {});
    }
    return { process: () => ({ spawnfile: '/fake/headless-shell' }), close: async () => {} };
  },
};
export default function test() {}
`;
function fakeProject(): { dir: string; log: string } {
  const dir = tempDir('izzy-ds-fake-playwright-');
  const pkg = path.join(dir, 'node_modules/@playwright/test');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@playwright/test', version: '0.0.0-test-input', type: 'module', exports: { '.': './index.mjs' } }));
  writeFileSync(path.join(pkg, 'index.mjs'), FAKE);
  return { dir, log: path.join(dir, 'fake.log') };
}
const fakeEnv = (log: string, mode = 'ok'): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_PLAYWRIGHT_LOG: log, FAKE_PLAYWRIGHT_MODE: mode };
  delete env.IMPECCABLE_BROWSER;
  return env;
};
const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe('impeccableBrowserEnv', () => {
  it("keeps a user-set IMPECCABLE_BROWSER, and never asks Playwright", async () => {
    // test input: the user's own choice; PLAYWRIGHT_BROWSERS_PATH names an empty folder, so asking Playwright would fail
    const env = { ...process.env, IMPECCABLE_BROWSER: '/user/chosen/chrome', PLAYWRIGHT_BROWSERS_PATH: tempDir('izzy-ds-no-browsers-') };
    expect(await impeccableBrowserEnv(repoRoot, env)).toEqual({ env: { IMPECCABLE_BROWSER: '/user/chosen/chrome' } });
  });

  it("says so when Playwright has no browser installed, and names the project's own playwright install chromium", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: tempDir('izzy-ds-no-browsers-') };
    delete env.IMPECCABLE_BROWSER;
    const got = await impeccableBrowserEnv(repoRoot, env);
    expect(got).toHaveProperty('error');
    const error = (got as { error: string }).error;
    expect(error).toContain("Playwright's headless chromium isn't installed");
    expect(error).toContain('install chromium');
    expect(error).toContain('node_modules'); // the project's own Playwright, by its path
    expect(error).not.toContain('npx');
  }, 60_000);
});

describe('impeccableBrowserEnv, round 2', () => {
  it("supplies Playwright's binary with PUPPETEER_DANGEROUS_NO_SANDBOX=true, as Playwright launches it (row 4), from the named chromium export (row 6)", async () => {
    const fake = fakeProject();
    expect(await impeccableBrowserEnv(fake.dir, fakeEnv(fake.log))).toEqual({
      env: { IMPECCABLE_BROWSER: '/fake/headless-shell', PUPPETEER_DANGEROUS_NO_SANDBOX: 'true' },
    });
  }, 60_000);

  it("leaves the user's environment as it is when their IMPECCABLE_BROWSER is kept (row 4)", async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, IMPECCABLE_BROWSER: '/user/chosen/chrome' };
    delete env.PUPPETEER_DANGEROUS_NO_SANDBOX;
    expect(await impeccableBrowserEnv(repoRoot, env)).toEqual({ env: { IMPECCABLE_BROWSER: '/user/chosen/chrome' } });
  });

  it('asks Playwright with a 30 s launch timeout (row 5)', async () => {
    const fake = fakeProject();
    await impeccableBrowserEnv(fake.dir, fakeEnv(fake.log));
    expect(readFileSync(fake.log, 'utf8')).toContain('options {"timeout":30000}');
  }, 60_000);

  it('a launch that never answers ends with SIGTERM first, within its deadline, and leaves nothing (row 5)', async () => {
    const fake = fakeProject();
    const t0 = Date.now();
    const got = await impeccableBrowserEnv(fake.dir, fakeEnv(fake.log, 'hang'), { timeoutMs: 1500 });
    expect(Date.now() - t0).toBeLessThan(1500 + 6000);
    expect((got as { error: string }).error).toMatch(/didn't start its headless chromium within 1.5 s/);
    const log = readFileSync(fake.log, 'utf8');
    expect(log).toContain('SIGTERM');
    expect(gone(Number(/pid (\d+)/.exec(log)![1]))).toBe(true);
  }, 60_000);
});

describe('runImpeccable', () => {
  it('runs impeccable with the env it is given (IMPECCABLE_BROWSER reaches the URL scan)', async () => {
    const root = tempDir('izzy-ds-impeccable-env-');
    const p = { ...classifyProject({}, {}), root, dir: repoRoot };
    // test input: a URL nothing serves; the scan stops at the browser before it would fetch it
    const out = await runImpeccable(p, ['http://127.0.0.1:9/'], { cli: CLI, env: { IMPECCABLE_BROWSER: MISSING } });
    expect(out.error).toContain(MISSING);
    expect(out.error).toContain('IMPECCABLE_BROWSER');
  }, 60_000);
});

describe('the kit Playwright config', () => {
  it("sets Playwright's default per-test timeout explicitly (30 s), so a slow page is bounded per unit", async () => {
    const files = kitWebFiles(classifyProject({}, {}), '.').filter((f) => f.path.startsWith('.izzy-ds/web/'));
    expect(files.map((f) => f.path)).toEqual(['.izzy-ds/web/playwright.config.mjs', '.izzy-ds/web/rendered.spec.mjs']);
    for (const f of files) expect(isRepoPath(f.path)).toBe(true);
    const config = (await import(pathToFileURL(path.join(repoRoot, 'templates/web/playwright.config.mjs')).href)) as { default: { timeout?: number } };
    expect(config.default.timeout).toBe(30_000);
  });

  it("turns off Playwright's git capture, which its default turns on in CI: the runner then spawns no git (round 3, CI)", async () => {
    const config = (await import(pathToFileURL(path.join(repoRoot, 'templates/web/playwright.config.mjs')).href)) as { default: { captureGitInfo?: unknown } };
    expect(config.default.captureGitInfo).toEqual({ commit: false, diff: false });
  });
});
