// The suite's per-unit render (Plan 4 Task 12, round 2): what one Playwright test of the rendered pass records, run here
// with Playwright's Chromium and test inputs served by serveStatic from a temp folder (each page carries the FAKE DATA
// banner).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import { renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { tempDir } from '../../helpers/temp.js';

const BANNER = '<div translate="no" style="background:#b00020;color:#fff;padding:4px 8px;font:700 14px/1.4 sans-serif">FAKE DATA — test input</div>';
const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const A11Y_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

let browser: Browser;
let server: Running;
let site: string;
beforeAll(async () => {
  browser = await chromium.launch();
  site = tempDir('izzy-ds-suite-site-');
  mkdirSync(path.join(site, 'links'));
  // test input: 300 links, each one an interactive element the hover step visits
  const links = Array.from({ length: 300 }, (_, i) => `<a href="#l${i}">Link ${i}</a>`).join('\n');
  writeFileSync(path.join(site, 'links/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Links</title></head><body>${BANNER}<main>${links}</main></body></html>`);
  server = await serveStatic(site);
}, 60_000);
afterAll(async () => {
  await server?.stop();
  await browser?.close();
});

// test input: a unit of the rendered plan, at the given URL
const unitAt = (url: string, checks: RenderUnit['checks']): RenderUnit => ({
  id: renderedUnitId('web', 'Links', 'default', config), component: 'Links', state: 'default', config, url, checks, forcedColors: false, screenshot: '',
});
const planOf = (u: RenderUnit): RenderPlan => ({ v: 1, root: site, a11yTags: A11Y_AA, units: [u] });
// what the suite reads of Playwright's TestInfo: the test's timeout (and the screenshot path, unused without 'visual')
const infoWith = (timeout: number) => ({ timeout, snapshotPath: () => path.join(site, 'unused.png') });

describe('renderUnit', () => {
  it("stops the hover step at half the test's timeout, says how many elements it judged, and keeps axe", async () => {
    const u = unitAt(`${server.url}/links/`, ['axe', 'motion']);
    const started = Date.now();
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(6000), false, started);
    const took = Date.now() - started;
    expect(outcome.error).toBeUndefined();
    expect(Array.isArray(outcome.axe)).toBe(true); // the unit's other result is kept
    expect(outcome.motion).toEqual([]);
    const note = (outcome.motionNotes ?? []).find((n) => n.includes('time budget'));
    expect(note, JSON.stringify(outcome.motionNotes)).toMatch(/^hover scale: stopped at its time budget after judging \d+ of 300 elements$/);
    expect(Number(/judging (\d+) of/.exec(note!)![1])).toBeLessThan(300);
    expect(took).toBeLessThan(6000); // the deadline is 3 s in; one more hover cycle and the context's close at most
  }, 60_000);

  it('a page answering HTTP 404 is the unit\'s error, never a pass', async () => {
    const u = unitAt(`${server.url}/missing/`, ['axe']);
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect(outcome).toEqual({ id: u.id, error: `${server.url}/missing/ answered HTTP 404` });
  }, 60_000);
});
