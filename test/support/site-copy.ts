// The proof that the example's texts and links are izzy.agency's own (issue #180): the committed fixture, how it is
// written from the site's private repository, and how a platform's values are checked against it. The fixture holds
// hashes and places, never a text. What each platform shows is example-copy.ts.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../src/core/safe-fs.js';

/** izzy.agency's commit that every text and link of the example comes from. */
export const COMMIT = 'b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7';
export const FIXTURE = path.join(import.meta.dirname, '../fixtures/izzy-site-copy.json');
export const LOCALES = ['en', 'fr'] as const;
export type Locale = (typeof LOCALES)[number];

/** One text or link that a platform shows: its key in the fixture, its locale, the value, and the file it is in. */
export interface Shown {
  key: string;
  /** en or fr; any other locale has no entry, so it is reported. */
  locale: string;
  value: string;
  where: string;
}

/** Where the site holds a value. A link's value is the whole address of a page: the origin and the page's route. */
export type Source =
  | { file: string; pointer: string } // a string in a JSON file, by JSON pointer
  | { file: string; pattern: string } // the one match of a regular expression's group, in a file that is not JSON
  | { page: string } // the address of a page file under src/pages
  | { page: string; file: string; pointer: string }; // the address of a [slug] page, the slug by JSON pointer
export type Entry = Record<Locale, Source & { sha256: string }>;
export interface Fixture {
  about: string;
  commit: string;
  entries: Record<string, Entry>;
}

// ---- The check, without the checkout.

export const readFixture = (): Fixture => JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture;

const entryOf = (fixture: Fixture, key: string, locale: string) =>
  Object.hasOwn(fixture.entries, key) && Object.hasOwn(fixture.entries[key]!, locale) ? fixture.entries[key]![locale as Locale] : undefined;

/** What the fixture does not prove of one platform's texts and links, one line each: no entry, another hash, or a key in one locale only. */
export function unproven(shown: Shown[], fixture: Fixture): string[] {
  const problems: string[] = [];
  const locales = new Map<string, Set<string>>();
  for (const { key, locale, value, where } of shown) {
    locales.set(key, (locales.get(key) ?? new Set()).add(locale));
    const entry = entryOf(fixture, key, locale);
    if (entry === undefined) problems.push(`${key} ${locale} (${where}) has no entry in the fixture`);
    else if (sha256(value) !== entry.sha256) problems.push(`${key} ${locale} (${where}) is not the site's: ${sha256(value)}, the fixture has ${entry.sha256}`);
  }
  for (const [key, has] of locales) {
    const missing = LOCALES.filter((l) => !has.has(l));
    if (missing.length > 0) problems.push(`${key} is shown in ${[...has].join(', ')}, not in ${missing.join(', ')}`);
  }
  return problems;
}

/** The fixture's entries, as `key locale`, that none of these texts and links uses. */
export function unused(shown: Shown[], fixture: Fixture): string[] {
  const used = new Set(shown.map((s) => `${s.key} ${s.locale}`));
  return Object.keys(fixture.entries).flatMap((key) => LOCALES.map((l) => `${key} ${l}`)).filter((e) => !used.has(e));
}

// ---- The site's repository, only read: `git show` at the commit, whatever its HEAD is.

export type Site = (file: string) => string;

export function siteAt(repo: string): Site {
  try {
    execFileSync('git', ['-C', repo, 'cat-file', '-e', `${COMMIT}^{commit}`], { stdio: 'pipe' });
  } catch (cause) {
    throw new Error(`${repo} has no commit ${COMMIT}: IZZY_SITE must be a checkout of the izzy.agency site that has it`, { cause });
  }
  const files = new Map<string, string>();
  return (file) => {
    if (!files.has(file)) files.set(file, execFileSync('git', ['-C', repo, 'show', `${COMMIT}:${file}`], { encoding: 'utf8' }));
    return files.get(file)!;
  };
}

/** RFC 6901: a JSON pointer's value in a document. */
function at(doc: unknown, pointer: string): unknown {
  let cur = doc;
  for (const raw of pointer.split('/').slice(1)) {
    const seg = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    cur = typeof cur === 'object' && cur !== null && Object.hasOwn(cur, seg) ? (cur as Record<string, unknown>)[seg] : undefined;
  }
  return cur;
}

const ORIGIN = { file: 'astro.config.mjs', pattern: "const PROD_ORIGIN = '([^']+)'" };

/** The site's value at a source. Only strings: another type, or a place that is not there, throws. */
export function valueAt(site: Site, source: Source): string {
  if ('page' in source) {
    site(source.page); // throws when the site has no such page
    const slug = 'file' in source ? valueAt(site, { file: source.file, pointer: source.pointer }) : undefined;
    const route = source.page.replace(/^src\/pages\//, '').replace(/\.astro$/, '').replace(/(^|\/)index$/, '');
    if (route.includes('[slug]') !== (slug !== undefined)) throw new Error(`${source.page} and its slug do not fit`);
    return `${valueAt(site, ORIGIN)}/${route.replace('[slug]', () => slug!)}/`;
  }
  if ('pattern' in source) {
    const found = [...site(source.file).matchAll(new RegExp(source.pattern, 'g'))];
    if (found.length !== 1) throw new Error(`${source.file}: ${found.length} matches of ${source.pattern}, not 1`);
    return found[0]![1]!;
  }
  const value = at(JSON.parse(site(source.file)), source.pointer);
  if (typeof value !== 'string') throw new Error(`${source.file} ${source.pointer} is not a string`);
  return value;
}

// ---- Writing the fixture. Only keys come from the example; every value is read from the site.

/** The site's pages that the example links to, as files under src/pages/<locale>/. */
const PAGES: Record<string, Record<Locale, string>> = {
  'link.home': { en: 'index', fr: 'index' },
  'link.caseStudies': { en: 'case-studies', fr: 'etudes-de-cas' },
  'link.products': { en: 'products/index', fr: 'produits/index' },
  'link.blog': { en: 'blog/index', fr: 'blog/index' },
  'link.about': { en: 'about', fr: 'a-propos' },
  'link.contact': { en: 'contact', fr: 'contactez-nous' },
};
/** Texts the site holds in a file that is not JSON, the same in both locales. */
const IN_CODE: Record<string, { file: string; pattern: string }> = {
  'nav.languageCode.en': { file: 'src/components/LangSwitcher.astro', pattern: 'switchToEnglish[^>]*>([^<]+)</a>' },
  'nav.languageCode.fr': { file: 'src/components/LangSwitcher.astro', pattern: 'switchToFrench[^>]*>([^<]+)</a>' },
};

/** Where the site holds a key: a page, a service's field (by the site's own number), a text in code, else its i18n file. */
function sourceOf(site: Site, key: string, locale: Locale): Source {
  if (Object.hasOwn(PAGES, key)) return { page: `src/pages/${locale}/${PAGES[key]![locale]}.astro` };
  if (Object.hasOwn(IN_CODE, key)) return IN_CODE[key]!;
  const service = /^(?:link\.service\.(\d{3})|service\.(\d{3})\.(num|title|subtitle))$/.exec(key);
  if (service) {
    const file = `src/content/services/${locale}.json`;
    const num = service[1] ?? service[2];
    const index = (JSON.parse(site(file)) as { num: string }[]).findIndex((s) => s.num === num);
    if (index < 0) throw new Error(`${file} has no service ${num}`);
    if (service[1]) return { page: `src/pages/${locale}/services/[slug].astro`, file, pointer: `/${index}/slug` };
    return { file, pointer: `/${index}/${service[3]}` };
  }
  return { file: `src/i18n/${locale}.json`, pointer: `/${key.replaceAll('~', '~0').replaceAll('/', '~1')}` };
}

/** The fixture for the keys the platforms show. */
export function buildFixture(site: Site, shown: Shown[]): Fixture {
  const keys = [...new Set(shown.map((s) => s.key))].sort((a, b) => (a < b ? -1 : 1));
  const entry = (key: string, locale: Locale) => {
    const source = sourceOf(site, key, locale);
    return { ...source, sha256: sha256(valueAt(site, source)) };
  };
  return {
    about:
      "SHA-256 (of the UTF-8 bytes) of each izzy.agency text and link the example shows, and its place in the site's repository at the commit; a link is hashed as its whole address. Generated, never edited by hand: test/examples/copy-proof.test.ts says how.",
    commit: COMMIT,
    entries: Object.fromEntries(keys.map((key) => [key, { en: entry(key, 'en'), fr: entry(key, 'fr') }])),
  };
}

export const renderFixture = (fixture: Fixture): string => `${JSON.stringify(fixture, null, 2)}\n`;
