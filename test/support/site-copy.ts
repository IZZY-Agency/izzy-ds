// The proof that the example's texts and links are izzy.agency's own (issue #180): the committed fixture, how it is
// written from the site's private repository, and how a platform's values are checked against it. The fixture holds
// hashes and places, never a text. What each platform shows is example-copy.ts.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { sha256 } from '../../src/core/safe-fs.js';
import { readJsonSource } from '../../src/lifecycle/json.js';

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

/** Texts the site holds in a file that is not JSON, each by a name: the fixture has the name, the pattern stays here. */
const SELECTORS = {
  'langSwitcher.en': { file: 'src/components/LangSwitcher.astro', pattern: /switchToEnglish[^>]*>([^<]+)<\/a>/g },
  'langSwitcher.fr': { file: 'src/components/LangSwitcher.astro', pattern: /switchToFrench[^>]*>([^<]+)<\/a>/g },
  'nav.logoAlt': { file: 'src/components/Nav.astro', pattern: /<img\b[^>]*\balt="([^"]+)"/g },
  'astroConfig.origin': { file: 'astro.config.mjs', pattern: /const PROD_ORIGIN = '([^']+)'/g },
};
type Selector = keyof typeof SELECTORS;

const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'not a sha256');
// a path in the site's repository: relative, POSIX, no `.` or `..` part
const file = z.string().regex(/^(?!\/)(?:(?!\.{1,2}(?:\/|$))[^/\\\s:]+(?:\/|$))+(?<!\/)$/, 'not a relative path');
const pointer = z.string().regex(/^(?:\/[^/\s]*)+$/, 'not a JSON pointer');
const page = file.startsWith('src/pages/').endsWith('.astro');
const selector = z.enum(Object.keys(SELECTORS) as [Selector, ...Selector[]]);
/** Where the site holds a value. A link's value is the whole address of a page: the origin and the page's route. */
const source = z.union([
  z.strictObject({ file, pointer, sha256: hash }), // a string in a JSON file, by JSON pointer
  // a named place in a file that is not JSON, which is the selector's own file
  z.strictObject({ file, selector, sha256: hash }).refine((s) => s.file === SELECTORS[s.selector].file, 'not the file of its selector'),
  z.strictObject({ page, sha256: hash }), // the address of a page file
  z.strictObject({ page, file, pointer, sha256: hash }), // the address of a [slug] page, the slug by JSON pointer
]);
const entry = z.strictObject({ en: source, fr: source });
const fixtureSchema = z.strictObject({ about: z.string(), commit: z.literal(COMMIT), entries: z.record(z.string().regex(/^[\w.]+$/), entry) });
type Without<T> = T extends unknown ? Omit<T, 'sha256'> : never;
export type Source = Without<z.infer<typeof source>>;
export type Entry = z.infer<typeof entry>;
export type Fixture = z.infer<typeof fixtureSchema>;

// ---- The check, without the checkout.

/** The fixture's text, read strictly: no key twice (JSON.parse would keep the last one silently) and no member it does not know. */
export function parseFixture(text: string): Fixture {
  const read = readJsonSource(text);
  if (!read.ok) throw new Error(`the fixture is not read: ${JSON.stringify(read)}`);
  const parsed = fixtureSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`the fixture is not read: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
export const readFixture = (): Fixture => parseFixture(readFileSync(FIXTURE, 'utf8'));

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

/** Why a test that scans a checkout's working tree can't run on this one, or null. Such a test can't read at a commit as siteAt does. */
export function workingTreeProblem(repo: string, commit: string): string | null {
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8' });
  const why = 'it scans the working tree, so it cannot read at a commit as the other tests do';
  const head = git('rev-parse', 'HEAD').trim();
  if (head !== commit) return `this test needs the IZZY_SITE checkout's HEAD at ${commit}, and it is at ${head}: ${why}`;
  const changed = git('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter((l) => l !== '');
  if (changed.length > 0) return `this test needs an IZZY_SITE checkout with no changed or untracked file, and it has ${changed.length} (${changed[0]!.slice(3)}): ${why}`;
  return null;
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

/**
 * The files that decide which addresses the site serves: both service routes and the origin. A link of a service is
 * made from the service's slug, and that is right only while getStaticPaths of each route returns every record of its
 * services file. These hashes are written by hand and never generated: when COMMIT moves and one of the files has
 * changed, the test with the checkout fails until a person has read getStaticPaths (and PROD_ORIGIN) again and
 * updated the hash here. Read at b078e5c: both routes map every record.
 */
export const ROUTE_FILES: Record<string, string> = {
  'src/pages/en/services/[slug].astro': 'sha256:d8c7011ac1d36b73e705cd31c6f26b660d7e7ad7f61b8c78ce0f5eea834deb2e',
  'src/pages/fr/services/[slug].astro': 'sha256:ca65e0b82363cb4cbdc89412ae4751678b4078b51f999c869120a20746cc50c1',
  'astro.config.mjs': 'sha256:4d100600d1b07398ca28c8fe8cbff576230f95024b1c40a5c96f27de8ae184bf',
};
const select = (name: Selector) => ({ file: SELECTORS[name].file, selector: name });

/** The site's value at a source. Only strings: another type, or a place that is not there, throws. */
export function valueAt(site: Site, source: Source): string {
  if ('page' in source) {
    site(source.page); // throws when the site has no such page
    const slug = 'file' in source ? valueAt(site, { file: source.file, pointer: source.pointer }) : undefined;
    const route = source.page.replace(/^src\/pages\//, '').replace(/\.astro$/, '').replace(/(^|\/)index$/, '');
    if (route.includes('[slug]') !== (slug !== undefined)) throw new Error(`${source.page} and its slug do not fit`);
    return `${valueAt(site, select('astroConfig.origin'))}/${route.replace('[slug]', () => slug!)}/`;
  }
  if ('selector' in source) {
    const found = [...site(source.file).matchAll(SELECTORS[source.selector].pattern)];
    if (found.length !== 1) throw new Error(`${source.file}: ${source.selector} is there ${found.length} times, not once`);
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
/** Texts of a selector, the same in both locales. */
const IN_CODE: Record<string, Selector> = { 'nav.languageCode.en': 'langSwitcher.en', 'nav.languageCode.fr': 'langSwitcher.fr', 'app.name': 'nav.logoAlt' };

/** Where the site holds a key: a page, a service's field (by the site's own number), a text in code, else its i18n file. */
function sourceOf(site: Site, key: string, locale: Locale): Source {
  if (Object.hasOwn(PAGES, key)) return { page: `src/pages/${locale}/${PAGES[key]![locale]}.astro` };
  if (Object.hasOwn(IN_CODE, key)) return select(IN_CODE[key]!);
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
      "SHA-256 (of the UTF-8 bytes) of each izzy.agency text and link the example shows, and its place in the site's repository at the commit; a link is hashed as its whole address. Generated, never edited by hand: test/examples/copy-proof.update.test.ts writes it.",
    commit: COMMIT,
    entries: Object.fromEntries(keys.map((key) => [key, { en: entry(key, 'en'), fr: entry(key, 'fr') }])),
  };
}

export const renderFixture = (fixture: Fixture): string => `${JSON.stringify(fixture, null, 2)}\n`;

/** Writes the fixture again from the checkout env.IZZY_SITE names. Never in CI, where nobody would see the change; and only once everything is generated. */
export function updateFixture(target: string, shown: Shown[], env: NodeJS.ProcessEnv): void {
  if (env.CI || env.GITHUB_ACTIONS) throw new Error('UPDATE_SITE_COPY writes the committed fixture, so it runs on a developer\'s machine, never in CI');
  if (!env.IZZY_SITE) throw new Error('UPDATE_SITE_COPY needs IZZY_SITE, a checkout of the izzy.agency site');
  const text = renderFixture(buildFixture(siteAt(env.IZZY_SITE), shown));
  parseFixture(text);
  writeFileSync(target, text);
}
