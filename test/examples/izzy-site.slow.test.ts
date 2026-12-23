// The IZZY example app as built (PR #76 review 1): the pages `astro build` writes, read as HTML. The example's slow tests
// had no build or server before this file; this one builds the app once, with the example's own Astro, into a
// temporary folder beside the checkout, and asserts on the written files.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`), as izzy-app.slow.test.ts does.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Parser } from 'htmlparser2';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';
import { EXAMPLE, webCopy } from '../support/example-copy.js';
import { readFixture } from '../support/site-copy.js';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 240_000 });

const app = path.join(packageRoot(), 'examples/izzy/web');
let out: string;
let based: string; // the same app with a base path, no trailing slash and the pseudo-locale (review E05)
const page = (p: string, dir = out) => readFileSync(path.join(dir, p), 'utf8');
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]!).filter((h) => h.startsWith('/'));
const catalog = (locale: string) => JSON.parse(readFileSync(path.join(app, `src/i18n/${locale}.json`), 'utf8')) as Record<string, string>;
const site = JSON.parse(readFileSync(path.join(app, 'src/content/site.json'), 'utf8')) as { copyrightYear: string };

beforeAll(async () => {
  // beside the checkout, not in the OS temp folder: Astro moves its prerendered assets into the output folder with a
  // rename, which fails across devices (EXDEV), and a CI container's /tmp is another device than its workspace
  const beside = path.join(packageRoot(), 'node_modules', '.cache', 'izzy-ds-tests');
  mkdirSync(beside, { recursive: true });
  out = tempDir('izzy-ds-example-site-', beside);
  based = tempDir('izzy-ds-example-site-based-', beside);
  // the build runs as a developer's would: without the pseudo flag and without the variables vitest sets for its own
  // Vite (BASE_URL among them, which would override the config's base in the child build)
  const vitestVars = new Set(['IZZY_DS_PSEUDO', 'BASE_URL', 'MODE', 'DEV', 'PROD', 'SSR', 'NODE_ENV', 'TEST']);
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !vitestVars.has(k) && !k.startsWith('VITEST')));
  const env = { ...rest, ASTRO_TELEMETRY_DISABLED: '1' };
  const astro = (args: string[], pseudo: boolean) =>
    run(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build', ...args], { cwd: app, env: pseudo ? { ...env, IZZY_DS_PSEUDO: '1' } : env, timeout: 110_000 });
  // test input: the example's own config with a deployment base and the strict slash policy; --config is relative to
  // the project root (Astro CLI reference)
  const config = path.join(based, 'astro.config.mjs');
  writeFileSync(config, `import config from ${JSON.stringify(path.join(app, 'astro.config.mjs'))};\nexport default { ...config, base: '/demo', trailingSlash: 'never' };\n`);
  await astro(['--outDir', out], false);
  await astro(['--config', path.relative(app, config), '--outDir', path.join(based, 'dist')], true);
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

// Issue #180: copy-proof.test.ts checks what the example's files hold; this checks what the built pages show, so a text
// typed into a template, or a link its reading of the code misses, is found too. No checkout of the site is needed.
describe("every text and link of the built pages is the site's own (test/fixtures/izzy-site-copy.json)", () => {
  /** What a page gives a reader: its language, its texts (the attributes read aloud or shown included) and its links out. */
  function read(html: string): { lang: string; texts: string[]; links: string[] } {
    const texts: string[] = [];
    const out: string[] = [];
    let lang = '';
    let text = '';
    let skip = 0; // inside <script> or <style>
    const flush = () => {
      if (text.trim() !== '') texts.push(text.trim());
      text = '';
    };
    const parser = new Parser({
      onopentag(name, attributes) {
        flush();
        if (name === 'html') lang = attributes.lang ?? '';
        if (name === 'script' || name === 'style') skip++;
        for (const a of ['alt', 'title', 'placeholder', 'aria-label', 'aria-description', 'aria-valuetext', 'aria-roledescription']) if (attributes[a]) texts.push(attributes[a]);
        if (name === 'meta' && /description|title/i.test(attributes.name ?? attributes.property ?? '')) texts.push(attributes.content ?? '');
        if (name === 'input' && /^(button|submit|reset)$/.test(attributes.type ?? '') && attributes.value) texts.push(attributes.value);
        // a path or a fragment is the app's own page or file; `//host` is a site
        for (const a of ['href', 'src', 'action', 'formaction']) if (attributes[a] && !/^(#|\/(?!\/)|data:)/.test(attributes[a])) out.push(attributes[a]);
      },
      onclosetag(name) {
        flush();
        if (name === 'script' || name === 'style') skip--;
      },
      ontext(data) {
        if (skip === 0) text += data;
      },
    });
    parser.end(html);
    return { lang, texts, links: out };
  }
  const { entries } = readFixture();
  const proven = (lang: string) => new Set(Object.values(entries).map((e) => e[lang as 'en' | 'fr']?.sha256));
  const pages = () => readdirSync(out, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html')).map((f) => f.replaceAll('\\', '/')).sort();

  it('shows no text that is not in the fixture', () => {
    const problems: string[] = [];
    const files = pages();
    for (const p of ['404.html', 'index.html', 'en/services/index.html', 'fr/services/index.html', 'en/404/index.html', 'fr/404/index.html']) expect(files).toContain(p);
    for (const c of ['Button', 'Card', 'EmptyState', 'Navigation', 'TextField']) expect(files, c).toContain(`fr/izzy-ds/states/${c}/default/index.html`);
    for (const file of files) {
      const { lang, texts } = read(page(file));
      expect(texts.length, file).toBeGreaterThan(0);
      const hashes = proven(lang);
      const has = (text: string) => hashes.has(sha256(text));
      // the kit's gallery pages have the kit's own title: <component> · <state>
      const [, component, state] = /\/izzy-ds\/states\/(\w+)\/([\w-]+)\/index\.html$/.exec(file) ?? [];
      for (const text of texts) {
        if (component !== undefined && text === `${component} · ${state}`) continue;
        // the site fills the year of its footer line from the clock, the example from its content (site.json)
        if (has(text) || has(text.replace(site.copyrightYear, '{year}'))) continue;
        // a card's link is named by two of the site's texts: its visible text, then the service's title
        const words = text.split(' ');
        if (words.some((_, i) => i > 0 && has(words.slice(0, i).join(' ')) && has(words.slice(i).join(' ')))) continue;
        problems.push(`${file}: ${JSON.stringify(text)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('links out only to pages in the fixture, and to every one that copy-proof.test.ts reads from the code', () => {
    const shown: Record<string, Set<string>> = { en: new Set(), fr: new Set() };
    for (const file of pages()) {
      const { lang, links: outward } = read(page(file));
      const hashes = proven(lang);
      for (const link of outward) {
        expect(hashes.has(sha256(link)), `${file}: ${link}`).toBe(true);
        shown[lang]!.add(link);
      }
    }
    for (const lang of ['en', 'fr']) {
      const read = webCopy(EXAMPLE).filter((s) => s.locale === lang && s.key.startsWith('link.')).map((s) => s.value);
      expect([...shown[lang]!].sort(), lang).toEqual([...new Set(read)].sort());
    }
  });
});
