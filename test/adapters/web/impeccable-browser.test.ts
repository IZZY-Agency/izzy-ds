// impeccable's URL scan in the rendered stage uses Playwright's own headless chromium (Plan 4 Task 12, controller
// ruling on concern 1), unless the user's environment names a browser in IMPECCABLE_BROWSER, which wins.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { impeccableBrowserEnv } from '../../../src/adapters/web/rendered/impeccable-browser.js';
import { classifyProject } from '../../../src/adapters/web/project.js';
import { kitWebFiles } from '../../../src/adapters/web/kit-files.js';
import { runImpeccable } from '../../../src/adapters/web/source/impeccable-run.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const MISSING = '/nonexistent/izzy-ds-test-input/chrome'; // test input: a browser path that names no file

describe('impeccableBrowserEnv', () => {
  it("keeps a user-set IMPECCABLE_BROWSER, and never asks Playwright", async () => {
    // test input: the user's own choice; PLAYWRIGHT_BROWSERS_PATH names an empty folder, so asking Playwright would fail
    const env = { ...process.env, IMPECCABLE_BROWSER: '/user/chosen/chrome', PLAYWRIGHT_BROWSERS_PATH: tempDir('izzy-ds-no-browsers-') };
    expect(await impeccableBrowserEnv(repoRoot, env)).toEqual({ env: { IMPECCABLE_BROWSER: '/user/chosen/chrome' } });
  });

  it('says so when Playwright has no browser installed, and names npx playwright install chromium', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: tempDir('izzy-ds-no-browsers-') };
    delete env.IMPECCABLE_BROWSER;
    const got = await impeccableBrowserEnv(repoRoot, env);
    expect(got).toHaveProperty('error');
    const error = (got as { error: string }).error;
    expect(error).toContain("Playwright's headless chromium isn't installed");
    expect(error).toContain('npx playwright install chromium');
  }, 60_000);
});

describe('runImpeccable', () => {
  it('runs impeccable with the env it is given (IMPECCABLE_BROWSER reaches the URL scan)', async () => {
    const root = tempDir('izzy-ds-impeccable-env-');
    const p = { ...classifyProject({}, {}), root, dir: repoRoot };
    // test input: a URL nothing serves; the scan stops at the browser before it would fetch it
    const out = await runImpeccable(p, ['http://127.0.0.1:9/'], { env: { IMPECCABLE_BROWSER: MISSING } });
    expect(out.error).toContain(MISSING);
    expect(out.error).toContain('IMPECCABLE_BROWSER');
  }, 60_000);
});

describe('the kit Playwright config', () => {
  it("sets Playwright's default per-test timeout explicitly (30 s), so a slow page is bounded per unit", async () => {
    const files = kitWebFiles(classifyProject({}, {}), '.');
    expect(files.map((f) => f.path)).toEqual(['.izzy-ds/web/playwright.config.mjs', '.izzy-ds/web/rendered.spec.mjs']);
    for (const f of files) expect(isRepoPath(f.path)).toBe(true);
    const config = (await import(pathToFileURL(path.join(repoRoot, 'templates/web/playwright.config.mjs')).href)) as { default: { timeout?: number } };
    expect(config.default.timeout).toBe(30_000);
  });
});
