// The real cascade, in Chromium: the selectors tokens.css promises against what a browser computes. The token sets
// are test inputs (token-sets.ts), and the page carries the FAKE DATA banner. Nothing here prints; every context is
// closed after its case and the browser after the suite.
import { chromium, type Browser, type BrowserContext } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appearanceAttributes } from '../../../src/adapters/web/tokens/appearance.js';
import { webTokenOutput } from '../../../src/adapters/web/tokens/output.js';
import { parseConfig } from '../../../src/core/config.js';
import type { ResolvedSet } from '../../../src/core/seams.js';
import { configJson, fourAppearanceSet, INK, twoBrandSet } from './token-sets.js';

type Scheme = 'light' | 'dark';
type Contrast = 'more' | 'no-preference';

let browser: Browser | undefined;
const open = new Set<BrowserContext>();

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  for (const context of open) await context.close();
  await browser?.close();
});

async function tokensCss(set: ResolvedSet): Promise<string> {
  const files = await webTokenOutput.generate(set, parseConfig(configJson()));
  const css = files.find((f) => f.path === 'tokens-dist/css/tokens.css')?.contents;
  if (typeof css !== 'string') throw new Error('tokens.css missing');
  return css;
}

const BANNER = '<p translate="no" style="color:#fff;background:#b00020">FAKE DATA — test input</p>';

/** --fx-color-text-default on <html>, with these attributes, under this emulated system preference. */
async function ink(css: string, attrs: Record<string, string>, colorScheme: Scheme, contrast: Contrast = 'no-preference'): Promise<string> {
  const context = await browser!.newContext({ colorScheme, contrast });
  open.add(context);
  try {
    const page = await context.newPage();
    const attrText = Object.entries(attrs)
      .map(([k, v]) => ` ${k}="${v}"`)
      .join('');
    await page.setContent(`<!doctype html><html lang="en"${attrText}><head><style>${css}</style></head><body>${BANNER}</body></html>`);
    const value = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fx-color-text-default'));
    return value.trim();
  } finally {
    await context.close();
    open.delete(context);
  }
}

describe('two brands × light/dark (default { a, light })', () => {
  let css: string;
  beforeAll(async () => {
    css = await tokensCss(twoBrandSet());
  });

  it('follows the system with no attributes', async () => {
    expect(await ink(css, {}, 'light')).toBe(INK['a/light']!.css);
    expect(await ink(css, {}, 'dark')).toBe(INK['a/dark']!.css);
  });
  it('lets data-theme override the system either way', async () => {
    expect(await ink(css, { 'data-theme': 'light' }, 'dark')).toBe(INK['a/light']!.css);
    expect(await ink(css, { 'data-theme': 'dark' }, 'light')).toBe(INK['a/dark']!.css);
  });
  it('switches brand with data-brand, still following the system', async () => {
    expect(await ink(css, { 'data-brand': 'b' }, 'light')).toBe(INK['b/light']!.css);
    expect(await ink(css, { 'data-brand': 'b' }, 'dark')).toBe(INK['b/dark']!.css);
  });
  it('combines data-brand with an explicit data-theme', async () => {
    expect(await ink(css, { 'data-brand': 'b', 'data-theme': 'light' }, 'dark')).toBe(INK['b/light']!.css);
    expect(await ink(css, { 'data-brand': 'b', 'data-theme': 'dark' }, 'light')).toBe(INK['b/dark']!.css);
  });
});

describe('one brand × four appearances (default { a, light })', () => {
  let css: string;
  beforeAll(async () => {
    css = await tokensCss(fourAppearanceSet());
  });

  it('follows prefers-contrast with no attributes', async () => {
    expect(await ink(css, {}, 'light', 'more')).toBe(INK['a/high-contrast']!.css);
    expect(await ink(css, {}, 'dark', 'more')).toBe(INK['a/dark-high-contrast']!.css);
  });
  it('mixes an explicit attribute on one axis with the system preference on the other', async () => {
    expect(await ink(css, { 'data-theme': 'dark' }, 'light', 'more')).toBe(INK['a/dark-high-contrast']!.css);
    expect(await ink(css, { 'data-contrast': 'more' }, 'dark')).toBe(INK['a/dark-high-contrast']!.css);
    expect(await ink(css, { 'data-theme': 'light' }, 'dark', 'more')).toBe(INK['a/high-contrast']!.css);
  });
  it('renders every appearance from appearanceAttributes, under either colour scheme', async () => {
    for (const appearance of ['light', 'dark', 'high-contrast', 'dark-high-contrast']) {
      for (const scheme of ['light', 'dark'] as const) {
        expect(await ink(css, appearanceAttributes(appearance), scheme), `${appearance} under ${scheme}`).toBe(INK[`a/${appearance}`]!.css);
      }
    }
  });
});
