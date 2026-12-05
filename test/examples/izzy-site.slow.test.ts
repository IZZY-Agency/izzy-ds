// The IZZY example app as built (PR #76 review 1): the pages `astro build` writes, read as HTML. The example's slow tests
// had no build or server before this file; this one builds the app once, with the example's own Astro, into a
// temporary folder, and asserts on the written files.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`), as izzy-app.slow.test.ts does.
import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 240_000 });

const app = path.join(packageRoot(), 'examples/izzy/web');
let out: string;
const page = (p: string) => readFileSync(path.join(out, p), 'utf8');
const catalog = (locale: string) => JSON.parse(readFileSync(path.join(app, `src/i18n/${locale}.json`), 'utf8')) as Record<string, string>;
const site = JSON.parse(readFileSync(path.join(app, 'src/content/site.json'), 'utf8')) as { copyrightYear: string };

beforeAll(async () => {
  out = tempDir('izzy-ds-example-site-');
  const { IZZY_DS_PSEUDO: _inherited, ...rest } = process.env;
  await run(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build', '--outDir', out], {
    cwd: app,
    env: { ...rest, ASTRO_TELEMETRY_DISABLED: '1' },
    timeout: 230_000,
  });
});
afterAll(() => {
  if (out !== undefined) rmSync(out, { recursive: true, force: true });
});

describe('a missing URL', () => {
  // A static host and `astro preview` answer a missing URL (such as /fr/missing/) with the root dist/404.html and
  // status 404; before review E02 the app built only /<locale>/404/, so the answer was Astro's generic error page.
  it("gets the site's own 404 page in the source locale, with its heading and its way back", () => {
    const html = page('404.html');
    const t = catalog('en');
    expect(html).toMatch(/<html lang="en"/);
    expect(html).toMatch(new RegExp(`<h1[^>]*>${t['error.404.label']}</h1>`));
    expect(html).toContain(`href="/en/services/"`);
    expect(html).toContain(t['error.404.goHome']);
  });
});

describe('the root', () => {
  // review E08: Astro's redirect page had its own English text, no lang and a two-second delay
  it('is a page of the site in the source locale that sends the reader to its home at once', () => {
    const html = page('index.html');
    const t = catalog('en');
    expect(html).toMatch(/<html lang="en"/);
    expect(html).toContain(`<title>${t['services.pageTitle'].replace('&', '&amp;')}</title>`);
    expect(html).toMatch(/<meta http-equiv="refresh" content="0;url=\/en\/services\/"/);
    expect(html).toMatch(new RegExp(`<a href="/en/services/"[^>]*>${t['nav.capabilities']}</a>`));
    expect(html).not.toContain('Redirecting');
  });
});

describe('the services screen', () => {
  it("prints the footer year from the site's content, not from the build's clock", () => {
    expect(site.copyrightYear).toMatch(/^\d{4}$/);
    for (const locale of ['en', 'fr']) {
      const line = catalog(locale)['footer.copyright']!.replace('{year}', site.copyrightYear);
      expect(page(`${locale}/services/index.html`)).toContain(line);
    }
  });
});
