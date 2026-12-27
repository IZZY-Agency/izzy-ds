// The IZZY example app as built (PR #76 review 1): the pages `astro build` writes, read as HTML. The example's slow tests
// had no build or server before this file; this one builds the app once, with the example's own Astro, into a
// temporary folder beside the checkout, and asserts on the written files.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`), as izzy-app.slow.test.ts does.
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EXAMPLE, webCopy } from '../support/example-copy.js';
import { exampleFolder, buildExample, EXAMPLE_APP } from '../support/example-site.js';
import { cssProblems, pageProblems, provenWeb } from '../support/page-copy.js';
import { readFixture } from '../support/site-copy.js';
import { limit } from '../helpers/limits.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: 240_000 });

const app = EXAMPLE_APP;
let out: string;
let based: string; // the same app with a base path, no trailing slash and the pseudo-locale (review E05)
const page = (p: string, dir = out) => readFileSync(path.join(dir, p), 'utf8');
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]!).filter((h) => h.startsWith('/'));
const catalog = (locale: string) => JSON.parse(readFileSync(path.join(app, `src/i18n/${locale}.json`), 'utf8')) as Record<string, string>;
const site = JSON.parse(readFileSync(path.join(app, 'src/content/site.json'), 'utf8')) as { copyrightYear: string };

beforeAll(async () => {
  out = exampleFolder('izzy-ds-example-site-');
  based = exampleFolder('izzy-ds-example-site-based-');
  // test input: the example's own config with a deployment base and the strict slash policy; --config is relative to
  // the project root (Astro CLI reference)
  const config = path.join(based, 'astro.config.mjs');
  writeFileSync(config, `import config from ${JSON.stringify(path.join(app, 'astro.config.mjs'))};\nexport default { ...config, base: '/demo', trailingSlash: 'never' };\n`);
  await buildExample(out);
  await buildExample(path.join(based, 'dist'), ['--config', path.relative(app, config)], true);
  based = path.join(based, 'dist');
});
afterAll(() => {
  for (const d of [out, based && path.dirname(based)]) if (d) rmSync(d, { recursive: true, force: true });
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

describe('internal links', () => {
  // review E05: the app's own links come from Astro's locale URL helper, so a deployment base and the slash policy hold,
  // and the pseudo-locale keeps its route's casing
  it('respect the base path and trailingSlash: never, in every locale and on every page that links home', () => {
    expect(links(page('en-XA/services/index.html', based))).toEqual(['/demo/en-XA/services', '/demo/en/services', '/demo/fr/services']);
    expect(links(page('fr/services/index.html', based))).toEqual(['/demo/fr/services', '/demo/en/services', '/demo/fr/services']);
    expect(links(page('fr/404/index.html', based))).toEqual(['/demo/fr/services', '/demo/en/404', '/demo/fr/404', '/demo/fr/services']);
    expect(links(page('404.html', based))).toEqual(['/demo/en/services', '/demo/en/404', '/demo/fr/404', '/demo/en/services']);
    expect(links(page('index.html', based))).toEqual(['/demo/en/services']);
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

// Issue #180: copy-proof.test.ts checks what the example's files hold; this checks the pages as built, before any script
// runs, so a text typed into a template, or a link its reading of the code misses, is found too. The checker is
// test/support/page-copy.ts, with its own cases. No checkout of the site is needed.
describe("the pages as built, before any script runs, show only the site's texts and links (test/fixtures/izzy-site-copy.json)", () => {
  const web = webCopy(EXAMPLE);
  const proven = provenWeb(readFixture(), web.map((s) => s.key), site.copyrightYear);
  const built = () => readdirSync(out, { recursive: true, encoding: 'utf8' }).map((f) => `/${f.replaceAll('\\', '/')}`).sort();

  it('every page: its texts, and its links out, which are all the links that copy-proof.test.ts reads from the code', () => {
    const files = new Set(built());
    const pages = [...files].filter((f) => f.endsWith('.html'));
    for (const p of ['/404.html', '/index.html', ...['en', 'fr'].flatMap((l) => [`/${l}/services/index.html`, `/${l}/404/index.html`])]) expect(pages).toContain(p);
    for (const c of ['Button', 'Card', 'EmptyState', 'Navigation', 'TextField']) expect(pages, c).toContain(`/fr/izzy-ds/states/${c}/default/index.html`);
    const problems: string[] = [];
    const shown = new Set<string>();
    for (const route of pages) {
      const found = pageProblems(page(route), route, proven, files);
      problems.push(...found.problems);
      for (const link of found.links) shown.add(link);
    }
    expect(problems).toEqual([]);
    expect([...shown].sort()).toEqual([...new Set(web.filter((s) => s.key.startsWith('link.')).map((s) => s.value))].sort());
  });

  it('every stylesheet: it adds no text', () => {
    const sheets = built().filter((f) => f.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(0);
    expect(sheets.flatMap((f) => cssProblems(page(f)).map((p) => `${f}: ${p}`))).toEqual([]);
  });
});
