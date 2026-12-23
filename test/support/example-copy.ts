// What each platform of examples/izzy shows, as (key, locale, value), read from the example's own files: the input of
// the proof in site-copy.ts. Each list also refuses a site address that it does not read, so a new link can't be missed.
// A new platform is one more function in PLATFORMS.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { LOCALES, type Shown } from './site-copy.js';
import { scanSwift, type SwiftSource } from './swift-strings.js';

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
const CATALOG = `${SWIFT}/Localizable.xcstrings`;
type Catalog = { strings: Record<string, { localizations?: Record<string, { stringUnit?: { value?: unknown } }> }> };
const catalogOf = (root: string) => JSON.parse(readFileSync(path.join(root, CATALOG), 'utf8')) as Catalog;

const filesIn = (root: string, dir: string) =>
  readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => `${dir}/${f.replaceAll('\\', '/')}`).sort();
const swiftOf = (root: string) =>
  new Map<string, SwiftSource>(filesIn(root, SWIFT).filter((f) => f.endsWith('.swift')).map((f) => [f, scanSwift(readFileSync(path.join(root, f), 'utf8'), f)]));

/** The SwiftUI app: the String Catalog, each service's number as the card prints it, and every link to the site. */
export function iosCopy(root: string): Shown[] {
  // one catalog: a second one, or an older kind of table, could hold another text for a key
  const table = filesIn(root, SWIFT).find((f) => /\.(xcstrings|strings|stringsdict)$/i.test(f) && f !== CATALOG);
  if (table !== undefined) throw new Error(`${table}: a second file of texts, which the proof does not read`);

  const shown: Shown[] = [];
  for (const [key, { localizations = {} }] of Object.entries(catalogOf(root).strings)) {
    for (const [locale, localization] of Object.entries(localizations)) {
      // nothing beside the one text: no variations (plurals, devices) and no substitutions
      const value = localization.stringUnit?.value;
      if (typeof value !== 'string' || Object.keys(localization).length !== 1) throw new Error(`${key} ${locale} in the String Catalog is not one plain text`);
      shown.push({ key, locale, value, where: CATALOG });
    }
  }
  const reader = new Reader(new Map([...swiftOf(root)].map(([file, { code }]) => [file, code])));
  const link = (key: string, en: string, fr: string, where: string) => {
    shown.push({ key, locale: 'en', value: en, where }, { key, locale: 'fr', value: fr, where });
  };
  const services = `${SWIFT}/Screens/ServicesCatalog.swift`;
  const service =
    /Service\(\s*num: (\d+), title: LocalizedStringResource\("service\.(\d+)\.title"\), subtitle: LocalizedStringResource\("service\.(\d+)\.subtitle"\),\s*page: SitePage\(en: "([^"]*)", fr: "([^"]*)"\)/g;
  for (const [n, title, subtitle, en, fr] of reader.take(services, service) as [string, string, string, string, string][]) {
    const num = n.padStart(3, '0'); // DSCard prints three digits; the Card's pictures cover how the number is drawn
    if (title !== num || subtitle !== num) throw new Error(`${services}: service ${num} has the texts of ${title} and ${subtitle}`);
    link(`service.${num}.num`, num, num, services);
    link(`link.service.${num}`, en, fr, services);
  }
  const contact = `${SWIFT}/Support/ContactPage.swift`;
  for (const [fr, en] of reader.take(contact, /french \? "([^"]*)" : "([^"]*)"/g) as [string, string][]) link('link.contact', en, fr, contact);
  refuseRest(reader);
  return shown;
}

/** Where a string literal may stand: the code right before its opening quote, what it may be there, and for a name of the app's infrastructure the only files it may stand in. */
type Place = { after: RegExp; is: (value: string, known: { keys: Set<string>; links: Set<string> }) => boolean; files?: RegExp };
const PLACES: Place[] = [
  // a text: a key of the catalog, looked up as one
  { after: /\bLocalizedStringResource\($/, is: (v, { keys }) => keys.has(v) },
  { after: /: LocalizedStringResource = $/, is: (v, { keys }) => keys.has(v) },
  // a link that iosCopy reads
  { after: /\bSitePage\(en: (?:"[^"\n]*", fr: )?$/, is: (v, { links }) => links.has(v) },
  { after: /\bURL\(string: french \? (?:"[^"\n]*" : )?$/, is: (v, { links }) => links.has(v) },
  // the gallery's names of a component and its state, which no screen shows
  { after: /\bIzzyGalleryState\((?:"\w+", )?$/, is: (v) => /^[\w-]+$/.test(v), files: /\/Gallery\/\w+Gallery\.swift$/ },
  // names nobody reads: the language the app runs in, the locale of the digits, a test identifier
  { after: /\.preferredLocalizations\.first == $/, is: (v) => v === 'fr', files: /\/Support\/(?:ContactPage|SitePage)\.swift$/ },
  { after: /\bLocale\(identifier: $/, is: (v) => v === 'en_US_POSIX', files: /\/Components\/DSCard\.swift$/ },
  { after: /\.accessibilityIdentifier\($/, is: (v) => v === 'ds.control.text-field', files: /\/Components\/DSTextField\.swift$/ },
];

/** Forms that build an address, look a text up elsewhere, or give a name of PLACES another meaning. Matched as tokens: whitespace, a line break or backticks between them change nothing. */
const REFUSED: [RegExp, string][] = [
  // on anything, not only on an address: the example appends nothing
  [/\.[\s`]*append\w*(?:`?\s*\(\s*\w+\s*:)?/g, 'builds an address at run time'],
  [/\.[\s`]*(?:(?:delete|deleting)(?:Last)?Path\w*|(?:standardize|resolveSymlinks|resolvingSymlinks)\w*|(?:standardized|absoluteURL|baseURL)\b)/g, 'builds an address at run time'],
  [/\b(?:NSURL|URL)Components\b|\bURLQueryItem\b|\bNSURL\b|\bURLRequest\b|\brelativeTo\s*:|\.[\s`]*init`?\s*\(\s*(?:string|fileURLWithPath|filePath|dataRepresentation)\s*:/g, 'builds an address at run time'],
  [/\b(?:URL|SitePage)`?\s*(?:\(|\.[\s`]*(?:init|self)\b)/g, 'builds an address at run time'],
  [/\b(?:table|tableName|bundle)\s*:/g, 'looks a text up outside the one catalog'],
  [
    /\b(?:func|struct|class|enum|actor|protocol|extension|typealias|associatedtype|macro|case|var|let)[\s`]+(?:IzzyGalleryState|preferredLocalizations|Locale|accessibilityIdentifier|LocalizedStringResource|URL)\b/g,
    'declares again a name that the proof takes for the one it knows',
  ],
];
/** The addresses the app makes, each of constants that iosCopy reads, and the only file of each. */
const CONSTANT_URLS: [string, RegExp][] = [
  [`${SWIFT}/Support/ContactPage.swift`, /\bURL\(string: french \? "[^"\n]*" : "[^"\n]*"\)/g],
  [`${SWIFT}/Support/SitePage.swift`, /\bURL\(string: french \? fr : en\)/g],
  [`${SWIFT}/Screens/ServicesCatalog.swift`, /\bSitePage\(en: "[^"\n]*", fr: "[^"\n]*"\)/g],
];

/** What the Swift sources hold beside iosCopy's list: a string literal out of its place, or a form of REFUSED. */
export function iosUnlisted(root: string): string[] {
  const known = { keys: new Set(Object.keys(catalogOf(root).strings)), links: new Set(iosCopy(root).filter((s) => s.key.startsWith('link.')).map((s) => s.value)) };
  return [...swiftOf(root)].flatMap(([file, { code, masked, literals }]) => {
    const strings = literals
      .filter(({ value, start }) => value !== '' && !PLACES.some(({ after, is, files }) => (files?.test(file) ?? true) && is(value, known) && after.test(code.slice(0, start))))
      .map(({ value, line }) => `${file}:${line}: ${JSON.stringify(value)} is not a text or a link of the list, in its place`);
    const constants = CONSTANT_URLS.filter(([only]) => only === file);
    const forms = constants.reduce((text, [, constant]) => text.replace(constant, (all) => ' '.repeat(all.length)), masked);
    const refused = REFUSED.flatMap(([form, what]) => [...forms.matchAll(form)].map((m) => `${file}:${forms.slice(0, m.index).split('\n').length}: ${m[0].replace(/\s+/g, ' ')} ${what}`));
    return [...strings, ...refused];
  });
}

/** Every platform of the example, and what it shows. */
export const PLATFORMS: Record<string, (root: string) => Shown[]> = { web: webCopy, ios: iosCopy };
