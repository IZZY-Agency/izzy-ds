// The IZZY example app's copy (Plan 4 Task 19): a fixed key set, the curated 12 services (IZZY, 2026-10-28), no client
// name, and the specs' built-from as Task 20 attests them. These tests check the structure only; copy-proof.test.ts
// checks each listed value against the hashes of izzy.agency at b078e5c.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSpec } from '../../src/spec/parse.js';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const WEB = path.join(EXAMPLE, 'web');
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as unknown;
const LOCALES = ['en', 'fr'] as const;

const KEYS = [
  'nav.capabilities',
  'nav.products',
  'nav.caseStudies',
  'nav.blog',
  'nav.about',
  'nav.contact',
  'nav.switchToEnglish',
  'nav.switchToFrench',
  'nav.skipToMain',
  'nav.logoLabel',
  'nav.mainNavLabel',
  'services.heroLabel',
  'services.heading1',
  'services.heroDesc',
  'services.pageTitle',
  'accordion.viewDetails',
  'contact.cta',
  'contactPage.formName',
  'contactPage.formNamePlaceholder',
  'contactPage.formEmail',
  'contactPage.formEmailPlaceholder',
  'contactPage.formSending',
  'error.404.label',
  'error.404.desc',
  'error.404.goHome',
  'error.404.contactUs',
  'footer.copyright',
];

const SLUGS = [
  'ai-training',
  'agent-readiness-audit',
  'ai-security',
  'automatisation-ia-n8n',
  'ai-visibility-audit',
  'ai-integration',
  'product-engineering',
  'rescue-scale',
  'product-design',
  'fractional-cto',
  'branding',
  'long-term-support',
];

const NUMS = ['001', '002', '003', '004', '005', '006', '007', '008', '009', '012', '014', '016'];

type Service = { slug: string; num: string; title: string; subtitle: string };
const catalog = (loc: string) => json(path.join(WEB, `src/i18n/${loc}.json`)) as Record<string, string>;
const services = (loc: string) => json(path.join(WEB, `src/content/services/${loc}.json`)) as Service[];
const clients = (json(path.join(import.meta.dirname, '../fixtures/izzy-client-names.json')) as { source: string; names: string[] }).names;

describe('the IZZY example copy', () => {
  it('the client-name snapshot is non-empty, unique and sorted by code point', () => {
    expect(clients.length).toBeGreaterThan(0);
    expect(new Set(clients).size).toBe(clients.length);
    expect([...clients].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(clients);
    for (const n of clients) expect(n.trim().length, JSON.stringify(n)).toBeGreaterThan(0);
  });

  for (const loc of LOCALES) {
    it(`${loc}: the catalog holds exactly the listed keys, each a non-empty string`, () => {
      const c = catalog(loc);
      expect(Object.keys(c).sort()).toEqual([...KEYS].sort());
      for (const v of Object.values(c)) expect(typeof v === 'string' && v.trim().length > 0).toBe(true);
    });

    it(`${loc}: the services are the curated 12, in site order, with only slug, num, title and subtitle`, () => {
      const s = services(loc);
      // the site's own slug per locale: its French 001 is `formation-ia` (izzy.agency@b078e5c src/content/services/fr.json)
      expect(s.map((x) => x.slug)).toEqual(loc === 'fr' ? ['formation-ia', ...SLUGS.slice(1)] : SLUGS);
      expect(s.map((x) => x.num)).toEqual(NUMS);
      for (const x of s) {
        expect(Object.keys(x).sort()).toEqual(['num', 'slug', 'subtitle', 'title']);
        for (const f of ['title', 'subtitle'] as const) expect(typeof x[f] === 'string' && x[f].trim().length > 0, `${x.num} ${f}`).toBe(true);
      }
    });

    it(`${loc}: no value names a client`, () => {
      const values = [...Object.values(catalog(loc)), ...services(loc).flatMap((x) => [x.num, x.slug, x.title, x.subtitle])];
      const hits = clients.filter((n) => values.some((v) => v.toLowerCase().includes(n.toLowerCase())));
      expect(hits).toEqual([]);
    });
  }

  it("the Button spec says on Android that its disabled and loading labels' text contrast is not judged", () => {
    // Task 22's run: ATF's estimate warned on those labels only (TextContrastCheck 11 and 12), never on enabled text; the
    // judge sets those warnings aside on an inactive control (atf-not-run.ts, contrastOnInactive)
    const android = readFileSync(path.join(EXAMPLE, 'specs/components/button.md'), 'utf8').split('\n').find((l) => l.startsWith('On Android,'));
    expect(android).toMatch(/disabled and loading labels/);
    expect(android).toMatch(/`TextContrastCheck` `WARNING`/);
    expect(android).toMatch(/WCAG 1\.4\.3/);
    expect(android).toMatch(/text contrast is not judged on an inactive control/);
    expect(android).not.toMatch(/a11yFailOn/);
  });

  it('EmptyState and Card (its iOS link) are built from Button; the other components from nothing', () => {
    const spec = (p: string) => parseSpec(readFileSync(path.join(EXAMPLE, p), 'utf8'), p);
    for (const p of ['patterns/empty-state', 'components/card']) expect(spec(`specs/${p}.md`).builtFrom, p).toEqual(['Button']);
    for (const c of ['button', 'text-field', 'navigation']) expect(spec(`specs/components/${c}.md`).builtFrom, c).toEqual([]);
  });
});
