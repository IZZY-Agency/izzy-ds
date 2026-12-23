// What each platform of examples/izzy shows, as (key, locale, value), read from the example's own files: the input of
// the proof in site-copy.ts. Each list also refuses a site address that it does not read, so a new link can't be missed.
// A new platform is one more function in PLATFORMS.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { LOCALES, type Shown } from './site-copy.js';

export const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');

/** The source files under a folder, by extension, with their comments removed: `//` at a line's start or after a space, and block comments that start a line. */
function code(root: string, dir: string, extension: RegExp): Map<string, string> {
  const files = readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).filter((f) => extension.test(f)).sort();
  return new Map(
    files.map((f) => {
      const file = `${dir}/${f.replaceAll('\\', '/')}`;
      const text = readFileSync(path.join(root, file), 'utf8');
      return [file, text.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/(^|\s)\/\/.*$/gm, '$1')];
    }),
  );
}

/** Reads values out of the code by pattern; what it read is removed, so `rest` finds a site address nobody read. */
class Reader {
  private readonly files: Map<string, string>;
  constructor(files: Map<string, string>) {
    this.files = files;
  }
  /** The matches of a pattern in one file, at least one. */
  take(file: string, pattern: RegExp): string[][] {
    const text = this.files.get(file) ?? '';
    const found = [...text.matchAll(pattern)].map((m) => m.slice(1));
    if (found.length === 0) throw new Error(`${file}: nothing matches ${pattern}, so what it shows is not read; change example-copy.ts with it`);
    this.files.set(file, text.replace(pattern, ''));
    return found;
  }
  /** Every file that still names the site. */
  rest(): string[] {
    return [...this.files].filter(([, text]) => /izzy\.agenc/i.test(text)).map(([file]) => file);
  }
}
function refuseRest(reader: Reader): void {
  const rest = reader.rest();
  if (rest.length > 0) throw new Error(`a site address that example-copy.ts does not read, so nothing proves it: ${rest.join(', ')}`);
}

const NAV_LINKS: Record<string, string> = { 'nav.caseStudies': 'link.caseStudies', 'nav.products': 'link.products', 'nav.blog': 'link.blog', 'nav.about': 'link.about', 'nav.contact': 'link.contact' };

/** The web app: both catalogs, the services, the language codes, and every link to the site, built as the code builds it. */
export function webCopy(root: string): Shown[] {
  const shown: Shown[] = [];
  const json = <T>(file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8')) as T;
  const reader = new Reader(code(root, 'web/src', /\.(astro|ts|mjs)$/));

  const t = 'web/src/i18n/t.ts';
  const [[address]] = reader.take(t, /serviceHref = [^`]*`([^`]*)`/g) as [[string]];
  for (const locale of LOCALES) {
    const strings = `web/src/i18n/${locale}.json`;
    for (const [key, value] of Object.entries(json<Record<string, string>>(strings))) shown.push({ key, locale, value, where: strings });
    const services = `web/src/content/services/${locale}.json`;
    for (const { num, slug, title, subtitle } of json<Record<'num' | 'slug' | 'title' | 'subtitle', string>[]>(services)) {
      const texts = { num, title, subtitle };
      for (const [field, value] of Object.entries(texts)) shown.push({ key: `service.${num}.${field}`, locale, value, where: services });
      const href = address.replace('${siteLocale(locale)}', locale).replace('${slug}', () => slug);
      shown.push({ key: `link.service.${num}`, locale, value: href, where: `${services}, ${t}` });
    }
  }

  // the navigation: SITE, the locale and one slug per locale
  const nav = 'web/src/components/Navigation.astro';
  const [[origin]] = reader.take(nav, /const SITE = '([^']*)'/g) as [[string]];
  const link = (key: string, en: string, fr: string, where = nav) => {
    shown.push({ key, locale: 'en', value: en, where }, { key, locale: 'fr', value: fr, where });
  };
  for (const [key, en, fr] of reader.take(nav, /key: '([^']+)', href: site\('([^']*)', '([^']*)'\)/g) as [string, string, string][]) {
    link(NAV_LINKS[key] ?? key, `${origin}/en/${en}/`, `${origin}/fr/${fr}/`);
  }
  for (const [en, fr, key] of reader.take(nav, /href=\{site\('([^']*)', '([^']*)'\)\}>\{t\('([^']+)'\)/g) as [string, string, string][]) {
    link(NAV_LINKS[key] ?? key, `${origin}/en/${en}/`, `${origin}/fr/${fr}/`);
  }
  const [[homeFr, homeEn]] = reader.take(nav, /class="logo" href=\{`\$\{SITE\}\/\$\{fr \? '([^']*)' : '([^']*)'\}\/`\}/g) as [[string, string]];
  link('link.home', `${origin}/${homeEn}/`, `${origin}/${homeFr}/`);
  for (const [codeName] of reader.take(nav, /\{ code: '([^']+)', label:/g) as [string][]) {
    link(`nav.languageCode.${codeName}`, codeName.toUpperCase(), codeName.toUpperCase());
  }

  // the contact page, written out in each page and gallery that links to it
  for (const file of ['web/src/pages/404.astro', 'web/src/pages/[locale]/404.astro', 'web/src/pages/[locale]/services/index.astro']) {
    for (const [fr, en] of reader.take(file, /=== 'fr' \? '([^']*)' : '([^']*)'/g) as [string, string][]) link('link.contact', en, fr, file);
  }
  for (const file of ['web/src/izzy-ds/gallery/Button.astro', 'web/src/izzy-ds/gallery/EmptyState.astro']) {
    for (const [before, fr, en, after] of reader.take(file, /`([^`$]*)\$\{[^}]*\? '([^']*)' : '([^']*)'\}([^`]*)`/g) as [string, string, string, string][]) {
      link('link.contact', `${before}${en}${after}`, `${before}${fr}${after}`, file);
    }
  }
  refuseRest(reader);
  return shown;
}

const SWIFT = 'ios/IzzyExample';
type Catalog = { strings: Record<string, { localizations?: Record<string, { stringUnit?: { value?: string } }> }> };
const catalogOf = (root: string) => JSON.parse(readFileSync(path.join(root, SWIFT, 'Localizable.xcstrings'), 'utf8')) as Catalog;

/** The SwiftUI app: the String Catalog, each service's number as the card prints it, and every link to the site. */
export function iosCopy(root: string): Shown[] {
  const shown: Shown[] = [];
  for (const [key, { localizations = {} }] of Object.entries(catalogOf(root).strings)) {
    for (const [locale, { stringUnit }] of Object.entries(localizations)) {
      if (typeof stringUnit?.value !== 'string') throw new Error(`${key} ${locale} in the String Catalog is not one plain text`);
      shown.push({ key, locale, value: stringUnit.value, where: `${SWIFT}/Localizable.xcstrings` });
    }
  }
  const reader = new Reader(code(root, SWIFT, /\.swift$/));
  const link = (key: string, en: string, fr: string, where: string) => {
    shown.push({ key, locale: 'en', value: en, where }, { key, locale: 'fr', value: fr, where });
  };
  const services = `${SWIFT}/Screens/ServicesCatalog.swift`;
  const service =
    /Service\(\s*num: (\d+), title: LocalizedStringResource\("service\.(\d+)\.title"\), subtitle: LocalizedStringResource\("service\.(\d+)\.subtitle"\),\s*page: SitePage\(en: "([^"]*)", fr: "([^"]*)"\)/g;
  for (const [n, title, subtitle, en, fr] of reader.take(services, service) as [string, string, string, string, string][]) {
    const num = n.padStart(3, '0'); // DSCard prints three digits
    if (title !== num || subtitle !== num) throw new Error(`${services}: service ${num} has the texts of ${title} and ${subtitle}`);
    link(`service.${num}.num`, num, num, services);
    link(`link.service.${num}`, en, fr, services);
  }
  const contact = `${SWIFT}/Support/ContactPage.swift`;
  for (const [fr, en] of reader.take(contact, /french \? "([^"]*)" : "([^"]*)"/g) as [string, string][]) link('link.contact', en, fr, contact);
  refuseRest(reader);
  return shown;
}

/** String literals of the Swift sources that are not shown to anyone: a language, a locale for digits, a test identifier. */
const IOS_NAMES = new Set(['fr', 'en_US_POSIX', 'ds.control.text-field']);

/** The Swift sources' string literals that are no catalog key, no link of iosCopy, no gallery state and no known name. */
export function iosUnlisted(root: string): string[] {
  const known = new Set([...Object.keys(catalogOf(root).strings), ...iosCopy(root).filter((s) => s.key.startsWith('link.')).map((s) => s.value), ...IOS_NAMES]);
  return [...code(root, SWIFT, /\.swift$/)].flatMap(([file, text]) =>
    [...text.replace(/IzzyGalleryState\("\w+", "[\w-]+"\)/g, '').matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].filter((m) => m[1] !== '' && !known.has(m[1]!)).map((m) => `${file}: ${m[0]}`),
  );
}

/** Every platform of the example, and what it shows. */
export const PLATFORMS: Record<string, (root: string) => Shown[]> = { web: webCopy, ios: iosCopy };
