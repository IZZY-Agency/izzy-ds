// What each platform of examples/izzy shows, as (key, locale, value), read from the example's own files: the input of
// the proof in site-copy.ts. Each list also refuses a site address that it does not read, so a new link can't be missed.
// A new platform is one more function in PLATFORMS.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { scanKotlin } from './kotlin-strings.js';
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
  const known = { keys: new Set(Object.keys(catalogOf(root).strings)), links: linksOf(iosCopy(root)) };
  return unlisted(swiftOf(root), known, PLACES, CONSTANT_URLS, REFUSED);
}

const linksOf = (shown: Shown[]) => new Set(shown.filter((s) => s.key.startsWith('link.')).map((s) => s.value));

/** Spaces in the place of a text, its line breaks kept, so that what follows it stays on its line. */
const blank = (text: string) => text.replace(/[^\n]/g, ' ');
const lineAt = (text: string, at: number) => text.slice(0, at).split('\n').length;

/** What a platform's sources hold beside its list: a string literal in none of the places, or a refused form that is none of the constants. A constant with no `g` flag is allowed once in its file. */
function unlisted(sources: Map<string, SwiftSource>, known: { keys: Set<string>; links: Set<string> }, places: Place[], allowed: [string, RegExp][], refusedForms: [RegExp, string][]): string[] {
  return [...sources].flatMap(([file, { code, masked, literals }]) => {
    const strings = literals
      .filter(({ value, start }) => value !== '' && !places.some(({ after, is, files }) => (files?.test(file) ?? true) && is(value, known) && after.test(code.slice(0, start))))
      .map(({ value, line }) => `${file}:${line}: ${JSON.stringify(value)} is not a text or a link of the list, in its place`);
    const constants = allowed.filter(([only]) => only === file);
    const forms = constants.reduce((text, [, constant]) => text.replace(constant, blank), masked);
    const refused = refusedForms.flatMap(([form, what]) => [...forms.matchAll(form)].map((m) => `${file}:${lineAt(forms, m.index)}: ${m[0].replace(/\s+/g, ' ')} ${what}`));
    return [...strings, ...refused];
  });
}

const ANDROID = 'android/app/src';
/** The example's own build scripts. */
export const ANDROID_SCRIPTS = ['android/build.gradle.kts', 'android/settings.gradle.kts', 'android/app/build.gradle.kts'];
const KOTLIN = `${ANDROID}/main/kotlin/agency/izzy/ds/example/ui`;
const TABLES = { en: `${ANDROID}/main/res/values`, fr: `${ANDROID}/main/res/values-fr` };
/** The app's files that hold no text; the string tables and the Kotlin sources are read. Any other file is refused, since a layout, another folder of resources or a Java class could hold one. */
const NO_TEXT = /\/(?:res\/font\/\w+\.ttf|res\/xml\/locales_config\.xml|AndroidManifest\.xml)$/;

/** The files the app is built from: every source set but the tests. */
const androidFiles = (root: string) =>
  filesIn(root, ANDROID).filter((f) => !/^(?:test|androidTest)(?:\/|$)/.test(f.slice(ANDROID.length + 1)) && statSync(path.join(root, f)).isFile());
const kotlinOf = (root: string) =>
  new Map(androidFiles(root).filter((f) => f.endsWith('.kt')).map((f) => [f, scanKotlin(readFileSync(path.join(root, f), 'utf8'), f)]));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The text Android shows for a `<string>`: the XML entities, then Android's own escapes. A form that Android would change on the way is refused. */
function androidText(raw: string, where: string): string {
  const refuse = (what: string): never => {
    throw new Error(`${where} ${what}, which the proof does not read`);
  };
  const xml = raw.replace(/&(\w+);|&/g, (all, name?: string) => (name !== undefined && Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : refuse(`holds the entity ${all}`)));
  if (/^[@?]/.test(xml)) refuse('is a reference');
  if (/^[ \t\r\n]|[ \t\r\n]$|[ \t\r\n]{2}|[\t\r\n]/.test(xml)) refuse('holds white space that Android trims');
  return xml.replace(/\\u([0-9a-fA-F]{4})|\\([\s\S]?)|["']/g, (all, code?: string, char?: string) => {
    if (code !== undefined) return String.fromCharCode(parseInt(code, 16));
    if (char === 'n') return '\n';
    return char !== undefined && /^[\\'"@?]$/.test(char) ? char : refuse(`holds ${all}`);
  });
}

/** One table of strings: each name with its text, its line and whether it is for every locale. It may hold nothing but plain `<string>`s. */
function androidTable(root: string, file: string): Map<string, { value: string; every: boolean; line: number }> {
  const text = readFileSync(path.join(root, file), 'utf8').replace(/<!--[\s\S]*?-->/g, blank);
  const around = /^(<\?xml version="1\.0" encoding="utf-8"\?>\s*<resources>)[\s\S]*<\/resources>\s*$/.exec(text);
  if (around === null) throw new Error(`${file}:${lineAt(text, Math.max(0, text.search(/<resources\b/)))}: not one <resources> of strings`);
  const body = blank(around[1]!) + text.slice(around[1]!.length, text.lastIndexOf('</resources>'));
  const table = new Map<string, { value: string; every: boolean; line: number }>();
  const rest = body.replace(/<string name="(\w+)"( translatable="false")?>([^<]*)<\/string>/g, (all, name: string, every: string | undefined, raw: string, at: number) => {
    const line = lineAt(body, at);
    if (table.has(name)) throw new Error(`${file}:${line}: ${name} is there twice`);
    table.set(name, { value: androidText(raw, `${file}:${line}: ${name}`), every: every !== undefined, line });
    return blank(all);
  });
  const other = rest.search(/\S/);
  if (other >= 0) throw new Error(`${file}:${lineAt(rest, other)}: ${rest.slice(other).split('\n')[0]!.trim()} is not a plain <string>, which the proof does not read`);
  return table;
}

/** Whether a pattern holds `%1$s` and `%2$s`, each once, and beside them only punctuation. Read once from the left, as Android does: `%%` is one written percent sign, whatever follows it. */
function orderedPair(value: string): boolean {
  const placeholders: string[] = [];
  const rest = value.replace(/%%|%[12]\$s/g, (sign) => {
    if (sign !== '%%') placeholders.push(sign);
    return '';
  });
  return placeholders.sort().join() === '%1$s,%2$s' && /^[\s\p{P}]*$/u.test(rest) && !rest.includes('%');
}

/** What content-source.json says of the string resources: the site's key of each name, each service's number, and the names that are patterns. */
function androidSource(root: string) {
  type Source = { strings: Record<string, string>; labels: Record<string, string>; patterns: Record<string, unknown>; services: { num: string; slug: string }[] };
  const source = JSON.parse(readFileSync(path.join(root, 'android/content-source.json'), 'utf8')) as Source;
  const keys = new Map(Object.entries(source.strings));
  keys.set('app_name', 'app.name');
  for (const name of Object.keys(source.labels)) keys.set(name, name.replace(/^lang_option_/, 'nav.languageCode.'));
  const services = new Map(source.services.map(({ num, slug }) => [slug.replaceAll('-', '_'), num]));
  for (const [name, num] of services) for (const field of ['num', 'title', 'subtitle']) keys.set(`service_${name}_${field}`, `service.${num}.${field}`);
  return { keys, services, patterns: new Set(Object.keys(source.patterns)) };
}

/** The Compose app: the string resources, by the keys content-source.json gives them, and every link to the site. */
export function androidCopy(root: string): Shown[] {
  const tables = LOCALES.flatMap((locale) => ['strings.xml', 'strings_services.xml'].map((f) => ({ locale, file: `${TABLES[locale]}/${f}` })));
  const other = androidFiles(root).find((f) => !NO_TEXT.test(f) && !/\/kotlin\/.*\.kt$/.test(f) && !tables.some((t) => t.file === f));
  if (other !== undefined) throw new Error(`${other}: a file that the proof does not read`);
  const { keys, services, patterns } = androidSource(root);

  const shown: Shown[] = [];
  for (const { locale, file } of tables) {
    for (const [name, { value, every, line }] of androidTable(root, file)) {
      if (patterns.has(name)) {
        // how the card link is named, not a text of the site: no word can enter
        if (!orderedPair(value)) throw new Error(`${file}:${line}: ${name} is not its two placeholders, each once, and punctuation`);
        continue;
      }
      const key = keys.get(name);
      if (key === undefined) throw new Error(`${file}:${line}: ${name} has no key in content-source.json, so nothing proves it`);
      // a text that is not translated is shown in every locale
      for (const l of every ? LOCALES : [locale]) shown.push({ key, locale: l, value, where: file });
    }
  }

  const reader = new Reader(new Map([...kotlinOf(root)].map(([file, { code }]) => [file, code])));
  const link = (key: string, en: string, fr: string, where: string) => {
    shown.push({ key, locale: 'en', value: en, where }, { key, locale: 'fr', value: fr, where });
  };
  const catalog = `${KOTLIN}/services/ServiceCatalog.kt`;
  const entry = /\bServiceEntry\(\s*num = R\.string\.service_(\w+)_num,\s*title = R\.string\.service_(\w+)_title,\s*subtitle = R\.string\.service_(\w+)_subtitle,\s*pageEn = "([^"\n]*)",\s*pageFr = "([^"\n]*)",\s*\)/g;
  for (const [name, title, subtitle, en, fr] of reader.take(catalog, entry) as [string, string, string, string, string][]) {
    if (title !== name || subtitle !== name) throw new Error(`${catalog}: service ${name} has the texts of ${title} and ${subtitle}`);
    link(`link.service.${services.get(name) ?? name}`, en, fr, catalog);
  }
  reader.take(catalog, /\bif \(language == "fr"\) pageFr else pageEn\n/g); // which page is for which language
  const contact = `${KOTLIN}/services/ContactLinks.kt`;
  for (const [fr, en] of reader.take(contact, /\bif \(language == "fr"\) "([^"\n]*)" else "([^"\n]*)"/g) as [string, string][]) link('link.contact', en, fr, contact);
  refuseRest(reader);
  return shown;
}

const KOTLIN_PLACES: Place[] = [
  // a link that androidCopy reads
  { after: /\bpage(?:En|Fr) = $/, is: (v, { links }) => links.has(v), files: /\/services\/ServiceCatalog\.kt$/ },
  { after: /\bif \(language == "fr"\) (?:"[^"\n]*" else )?$/, is: (v, { links }) => links.has(v), files: /\/services\/ContactLinks\.kt$/ },
  // the gallery's names of a component and its state, which no screen shows
  { after: /(?:@DsState|(?<![\w.`])DsGalleryEntry)\((?:"[\w-]+", )?$/, is: (v) => /^[\w-]+$/.test(v), files: /\/gallery\/\w+Previews\.kt$/ },
  // names nobody reads: the language the app runs in, a test tag, an animation's name in the tools
  { after: /\bif \(language == $/, is: (v) => v === 'fr', files: /\/services\/(?:ServiceCatalog|ContactLinks)\.kt$/ },
  { after: /\bval language = if \(LocalConfiguration\.current\.locales\[0\]\.language == (?:"fr"\) )?$/, is: (v) => v === 'fr', files: /\/(?:ServicesScreen|NavigationPreviews)\.kt$/ },
  { after: /\bval language = if \(LocalConfiguration\.current\.locales\[0\]\.language == "fr"\) "fr" else $/, is: (v) => v === 'en', files: /\/(?:ServicesScreen|NavigationPreviews)\.kt$/ },
  { after: /(?<![\w.`])Language\($/, is: (v) => v === 'en' || v === 'fr', files: /\/components\/DsTopBar\.kt$/ },
  { after: /\bmodifier = Modifier(?:\.\w+\([^()"\n]*\))*\.testTag\($/, is: (v) => v === 'services.list' || v === 'services.card', files: /\/services\/ServicesScreen\.kt$/ },
  { after: /\bval \w+ by animate(?:Color|Float)AsState\(\s*targetValue = [^"\n]*,\s*animationSpec = [^"\n]*,\s*label = $/, is: (v) => /^(?:alpha|border|color|link|scale|title)$/.test(v), files: /\/components\/Ds\w+\.kt$/ },
];

const KNOWN_NAMES = '(?:stringResource|testTag|DsState|DsGalleryEntry|Language|animate(?:Color|Float)AsState|LocalConfiguration|ServiceEntry|contactUrl|openPage|openUri|toUpperCase|AnnotatedString|R)';
const AGAIN = 'declares again a name that the proof takes for the one it knows';
/** Not a line that only imports the name: what matters is where it is used. */
const USED = String.raw`(?<!\bimport [\w.]*)`;
/** The functions of Kotlin's standard library, of Compose and of Java that make a text out of another, by their exact names. */
const CHANGES = [
  'plus concat format append appendLine prependIndent insert repeat reversed joinTo joinToString padStart padEnd',
  'replace replaceFirst replaceFirstChar replaceBefore replaceBeforeLast replaceAfter replaceAfterLast replaceRange replaceIndent',
  'substring substringBefore substringBeforeLast substringAfter substringAfterLast subSequence slice split chunked windowed lines lineSequence',
  'removePrefix removeSuffix removeSurrounding removeRange drop dropLast dropWhile dropLastWhile take takeLast takeWhile takeLastWhile filter filterNot filterIndexed',
  'lowercase uppercase titlecase toLowerCase toUpperCase capitalize decapitalize trim trimStart trimEnd trimIndent trimMargin strip normalize encode',
  'toString toCharArray concatToString encodeToByteArray decodeToString',
].join(' ').replaceAll(' ', '|');
/** As REFUSED: forms that put a text or an address together or change one, look a text up elsewhere, or give a name of KOTLIN_PLACES another meaning. `names`: the string resources that are proven. */
const kotlinRefused = (names: string[]): [RegExp, string][] => [
  [/\+/g, 'builds a text or an address at run time'],
  // a call, on a receiver or on none (`with(title) { drop(1) }`), or a reference to the function
  [
    new RegExp(`(?:\\.[\\s\`]*)?\\b(?:${CHANGES})\\b(?=\`?\\s*[({])|::[\\s\`]*(?:${CHANGES})\\b`, 'g'),
    'changes a text, or works on something else: this reader knows no types, so look, and if it is no text of the site list its place in KOTLIN_ALLOWED',
  ],
  [/\b(?:Uri|URI|URL|Intent|buildString|StringBuilder|StringBuffer|StringJoiner|Formatter|MessageFormat|Regex|TextUtils|Html|HtmlCompat|Spann\w+|buildAnnotatedString|Char|CharArray)\b|\bString[\s`]*[(.:]/g, 'builds a text or an address at run time'],
  [new RegExp(`${USED}\\bAnnotatedString\\b`, 'g'), 'builds a text or an address at run time'],
  [/\b(?:ServiceEntry`?\s*\(|page(?:En|Fr)\b)/g, 'builds a text or an address at run time'],
  // a resource is named in its lookup, whose line KOTLIN_LINES holds, and it is a proven one
  [new RegExp(`(?<!\\bstringResource\\()\\bR[\\s\`]*\\.[\\s\`]*string\\b[\\s\`.\\w]*|\\bR\\.string\\.(?!(?:${names.join('|')})\\b)\\w*`, 'g'), 'names a text outside its lookup, or one that is not proven'],
  [/(?<!\bimport agency\.izzy\.ds\.example\.)\bR\b(?!\.(?:string|font)\b)/g, 'looks a text up outside the string tables'],
  [/\bandroid[\s`]*\.[\s`]*R\b/g, 'looks a text up outside the string tables'],
  [/\b(?:getString|getText|getQuantityString|getStringArray|getIdentifier|stringArrayResource|pluralStringResource|resources)\b/g, 'looks a text up outside the string tables'],
  [/\bimport\s+(?!agency\.izzy\.ds\.example\.R\s)[\w.`]+\.R\b/g, 'looks a text up outside the string tables'],
  // a function, also a generic one, an extension of any type or a member; then a value, a type, a parameter
  [new RegExp(`\\bfun\\b[^={}"]*?[\\s.>\`]${KNOWN_NAMES}(?=\`?\\s*\\()`, 'g'), AGAIN],
  [new RegExp(`\\b(?:val|var|class|object|interface|typealias)\\s+(?:<[^={}"]*>\\s*)?(?:[\\w<>?.]+\\.)?\`?${KNOWN_NAMES}\\b(?!\`?\\s*\\.)`, 'g'), AGAIN],
  [new RegExp(`\\b${KNOWN_NAMES}\`?\\s*:(?!:)|\\bva[lr]\\s*\\([^)]*\\b${KNOWN_NAMES}\\b|\\{[\\w\\s,()\`:<>?.]*\\b${KNOWN_NAMES}\\b[\\w\\s,()\`:<>?.]*->`, 'g'), AGAIN],
  [/\bimport\s+[\w.`]+\s+as\b/g, AGAIN],
];
/** The only places of forms that kotlinRefused has, each a complete expression: the pages and the contact link, which androidCopy reads, the one place that opens an address, capitals that the design asks for, and sums of sizes and of lists. */
const KOTLIN_ALLOWED: [string, RegExp][] = [
  [`${KOTLIN}/services/ServiceCatalog.kt`, /\bdata class ServiceEntry\([^)]*\)/],
  [`${KOTLIN}/services/ServiceCatalog.kt`, /\bif \(language == "[^"\n]*"\) pageFr else pageEn\n/],
  [`${KOTLIN}/services/ServiceCatalog.kt`, /\bServiceEntry\(\s*num = R\.string\.\w+,\s*title = R\.string\.\w+,\s*subtitle = R\.string\.\w+,\s*pageEn = "[^"\n]*",\s*pageFr = "[^"\n]*",\s*\)/g],
  [`${KOTLIN}/services/ContactLinks.kt`, /\bfun contactUrl\(language: String\): String =\s+if \(language == "[^"\n]*"\) "[^"\n]*" else "[^"\n]*"/],
  [`${KOTLIN}/OpenPage.kt`, /\bfun UriHandler\.openPage\(page: String\) \{\s+try \{\s+openUri\(page\)\s+\} catch \(_: IllegalArgumentException\) \{\s+\}\s+\}/],
  [`${KOTLIN}/components/DsTopBar.kt`, /\bprivate class Language\(val code: String, val label: String, val description: String\)/],
  // capitals as the web and iOS draw them by style, which Compose does not have; TalkBack reads the label as it is written
  [`${KOTLIN}/components/DsButton.kt`, /\btext = label\.toUpperCase\(Locale\.current\),\n/],
  [`${KOTLIN}/components/DsButton.kt`, /\{ text = AnnotatedString\(label\) \}/],
  [`${KOTLIN}/components/DsTextField.kt`, /\btext = label\.toUpperCase\(Locale\.current\),\n/],
  [`${KOTLIN}/components/DsTextField.kt`, /\{ text = AnnotatedString\(label\) \}/],
  [`${KOTLIN}/components/DsEmptyState.kt`, /\btext = title\.toUpperCase\(Locale\.current\),\n/],
  [`${KOTLIN}/components/DsEmptyState.kt`, /\{\s+text = AnnotatedString\(title\)\s+heading\(\)\s+\}/],
  [`${KOTLIN}/theme/DsFocusRing.kt`, /\bval outset = offset\.toPx\(\) \+ stroke \/ 2\n/],
  [`${KOTLIN}/theme/DsFocusRing.kt`, /\bsize = Size\(size\.width \+ 2 \* outset, size\.height \+ 2 \* outset\),\n/],
  // the bars' insets and the screen's own spacing: sums of Dp
  [
    `${KOTLIN}/services/ServicesScreen.kt`,
    /\bval room = PaddingValues\(\s*start = bars\.calculateStartPadding\(direction\) \+ DsSpace\.\w+,\s*top = bars\.calculateTopPadding\(\) \+ DsSpace\.\w+,\s*end = bars\.calculateEndPadding\(direction\) \+ DsSpace\.\w+,\s*bottom = bars\.calculateBottomPadding\(\) \+ DsSpace\.\w+,\s*\)\n/,
  ],
  [`${ANDROID}/debug/kotlin/agency/izzy/ds/example/gallery/ExampleGallery.kt`, /\boverride val entries: List<DsGalleryEntry> =\s+\w+Entries(?: \+ \w+Entries)+\n/],
];

/** What makes a line one of KOTLIN_LINES: it looks a text up, or an address goes through it on its way to the browser. */
const HELD = /\b(?:stringResource|openPage|openUri|\w*[uU]riHandler|contactUrl|currentPage|page)\b/;
const SERVICES = `${KOTLIN}/services`;
const PREVIEWS = `${ANDROID}/debug/kotlin/agency/izzy/ds/example/gallery`;
/**
 * Every line of the Kotlin sources that shows a text or carries an address, whole, and how often it stands in its file.
 * Somebody looked at each: it shows the catalog's text, or hands the address on, unchanged. A changed line is a new one.
 */
const KOTLIN_LINES: Record<string, Record<string, number>> = {
  [`${PREVIEWS}/ButtonPreviews.kt`]: {
    'text = stringResource(R.string.newsletter_subscribe),': 1,
    'text = stringResource(R.string.cta_book_scoping_call),': 1,
  },
  [`${PREVIEWS}/CardPreviews.kt`]: {
    'num = stringResource(service.num),': 1,
    'title = stringResource(service.title),': 1,
    'subtitle = stringResource(service.subtitle),': 1,
    'page = service.currentPage(),': 1,
  },
  [`${PREVIEWS}/EmptyStatePreviews.kt`]: {
    'title = stringResource(R.string.not_found_title),': 1,
    'message = stringResource(R.string.not_found_message),': 1,
    'action = stringResource(R.string.not_found_action),': 1,
  },
  [`${PREVIEWS}/NavigationPreviews.kt`]: {
    'title = stringResource(R.string.capabilities_section_label),': 1,
  },
  [`${PREVIEWS}/TextFieldPreviews.kt`]: {
    'label = stringResource(R.string.newsletter_email_label),': 1,
    'placeholder = stringResource(R.string.newsletter_email_placeholder),': 1,
    'supportingText = stringResource(R.string.newsletter_note),': 1,
  },
  [`${KOTLIN}/OpenPage.kt`]: {
    'internal fun UriHandler.openPage(page: String) {': 1,
    'openUri(page)': 1,
  },
  [`${KOTLIN}/components/DsButton.kt`]: {
    'val label = if (loading) stringResource(R.string.button_sending) else text': 1,
  },
  [`${KOTLIN}/components/DsCard.kt`]: {
    'page: String,': 1,
    'val uriHandler = LocalUriHandler.current': 1,
    'val linkText = stringResource(R.string.card_view_details)': 1,
    'val linkName = stringResource(R.string.card_link_name, linkText, title)': 1,
    '.pointerInput(page) { detectTapGestures(onTap = { uriHandler.openPage(page) }) },': 1,
    '.clickable(interactionSource = linkInteractions, indication = null) { uriHandler.openPage(page) }': 1,
  },
  [`${KOTLIN}/components/DsTopBar.kt`]: {
    'Language("en", stringResource(R.string.lang_option_en), stringResource(R.string.nav_switch_to_english)),': 1,
    'Language("fr", stringResource(R.string.lang_option_fr), stringResource(R.string.nav_switch_to_french)),': 1,
  },
  [`${SERVICES}/ContactLinks.kt`]: {
    'fun contactUrl(language: String): String =': 1,
  },
  [`${SERVICES}/ServiceCatalog.kt`]: {
    'fun ServiceEntry.page(language: String): String = if (language == "fr") pageFr else pageEn': 1,
  },
  [`${SERVICES}/ServicePage.kt`]: {
    'fun ServiceEntry.currentPage(): String = page(LocalConfiguration.current.locales[0].language)': 1,
  },
  [`${SERVICES}/ServicesScreen.kt`]: {
    'val uriHandler = LocalUriHandler.current': 1,
    'title = stringResource(R.string.capabilities_section_label),': 1,
    'text = stringResource(R.string.services_heading),': 1,
    'text = stringResource(R.string.services_intro),': 1,
    'num = stringResource(service.num),': 1,
    'title = stringResource(service.title),': 1,
    'subtitle = stringResource(service.subtitle),': 1,
    'page = service.page(language),': 1,
    'text = stringResource(R.string.cta_book_scoping_call),': 1,
    'onClick = { uriHandler.openPage(contactUrl(language)) },': 1,
  },
};
const LOOK = "a line that shows a text or opens an address changed: check that it shows the catalog's text unchanged, then list it";

/** The lines of HELD that KOTLIN_LINES does not hold, those that stand more often, and the listed ones that are gone. */
function heldLines(sources: Map<string, SwiftSource>): string[] {
  const seen = new Map<string, number>();
  const found = [...sources].flatMap(([file, { code, masked }]) => {
    const lines = code.split('\n');
    return masked.split('\n').flatMap((text, i) => {
      if (!HELD.test(text) || /^\s*(?:import|package)\b/.test(text)) return [];
      const line = lines[i]!.trim();
      const at = `${file}:${i + 1}: ${line}`;
      for (const call of text.matchAll(/\bstringResource\b/g)) if (!closes(text.slice(call.index))) return [`${at}, whose call does not end on its line, so the line is not the whole of it`];
      const count = (seen.get(`${file} ${line}`) ?? 0) + 1;
      seen.set(`${file} ${line}`, count);
      return count > (KOTLIN_LINES[file]?.[line] ?? 0) ? [`${at}: ${LOOK}`] : [];
    });
  });
  const gone = Object.entries(KOTLIN_LINES).flatMap(([file, lines]) =>
    Object.entries(lines).flatMap(([line, times]) => {
      const count = seen.get(`${file} ${line}`) ?? 0;
      return count < times ? [`${file}: ${line} is there ${count} times, not ${times}: ${LOOK}`] : [];
    }),
  );
  return [...found, ...gone];
}
/** Whether the first parenthesis of a text is closed in it; one with none has nothing to close. */
function closes(text: string): boolean {
  let depth = 0;
  for (const [sign] of text.matchAll(/[()]/g)) if ((depth += sign === '(' ? 1 : -1) === 0) return true;
  return depth === 0;
}

/** What a build or an installed package leaves in the example, by its exact path: no file of the example's own. */
const OUTPUTS = new Set(['web/node_modules', 'web/dist', 'android/.gradle', 'android/.kotlin', 'android/build', 'android/app/build', '.izzy-ds/cache', '.izzy-ds/android/.gradle', '.izzy-ds/android/.kotlin', '.izzy-ds/android/build', '.izzy-ds/ios/tools/.build', '.izzy-ds/ios/IzzyDSTestKit/.build']);
/** The kit's scripts, byte for byte the kit's (izzy-android-kit-sync.test.ts). */
const KIT_SCRIPTS = ['.izzy-ds/android/build.gradle.kts', '.izzy-ds/android/settings.gradle.kts'];
const buildScripts = (root: string, dir = ''): string[] =>
  readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const file = dir === '' ? e.name : `${dir}/${e.name}`;
    if (e.isDirectory()) return OUTPUTS.has(file) ? [] : buildScripts(root, file);
    return /\.gradle(?:\.kts)?$/.test(e.name) ? [file] : [];
  });

const PREFIXES: Record<string, string> = { android: 'http://schemas.android.com/apk/res/android', tools: 'http://schemas.android.com/tools' };
/** What an Android manifest shows that no string table holds: every reference to a text is to a proven one, an attribute that names or describes something is one, and the Android names have one prefix. */
function manifestUnlisted(root: string, file: string, names: Set<string>): string[] {
  const text = readFileSync(path.join(root, file), 'utf8').replace(/<!--[\s\S]*?-->/g, blank);
  const found = (at: number, form: string, what: string) => `${file}:${lineAt(text, at)}: ${form} ${what}`;
  // a prefix is read whatever its letters are: an attribute under one that this reader can't spell would go unseen
  const prefixes = [...text.matchAll(/\bxmlns(?::([^\s=]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .filter(([, prefix, one, other]) => PREFIXES[prefix ?? ''] !== (one ?? other))
    .map((m) => found(m.index, m[0], 'is a prefix that the proof does not know'));
  const attributes = [...text.matchAll(/([\w.-]+(?::[\w.-]+)?)\s*=\s*("[^"]*"|'[^']*')/g)].flatMap((m) => {
    const [all, name, quoted] = m as unknown as [string, string, string];
    const value = quoted.slice(1, -1);
    if (/^xmlns(?::|$)/.test(name)) return [];
    const shows = /label|description|title|text|summary|hint/i.test(name.replace(/^.*:/, ''));
    if (!shows && !/^\s*@.*\bstring\//.test(value) && !value.includes('&')) return [];
    return names.has(/^@string\/(\w+)$/.exec(value)?.[1] ?? '') ? [] : [found(m.index, all, 'is not a text of the string tables')];
  });
  return [...prefixes, ...attributes];
}

/** What makes a text, or takes in a file that could hold one, in the example's own build scripts. A plugin is declared there with `apply false`; any other `apply` can bring in a script. */
const GRADLE_REFUSED = /\bresValues?\b|\bmanifestPlaceholders\b|\bbuildConfigFields?\b|\bsourceSets?\b|\b(?:srcDirs?|setSrcDirs)\b|\bandroidComponents\b|\bapply\b(?!\s+false\b)/g;

/** What the Android sources hold beside androidCopy's list: in Kotlin as iosUnlisted, a text in a manifest that is no proven resource, or one that Gradle makes or takes in. */
export function androidUnlisted(root: string): string[] {
  const links = linksOf(androidCopy(root));
  const { keys, patterns } = androidSource(root);
  const names = [...keys.keys()];
  const kotlin = kotlinOf(root);
  return [
    ...heldLines(kotlin),
    ...unlisted(kotlin, { keys: new Set(), links }, KOTLIN_PLACES, KOTLIN_ALLOWED, kotlinRefused([...names, ...patterns])),
    ...androidFiles(root).filter((f) => f.endsWith('AndroidManifest.xml')).flatMap((f) => manifestUnlisted(root, f, new Set(names))),
    ...buildScripts(root).filter((f) => ![...ANDROID_SCRIPTS, ...KIT_SCRIPTS].includes(f)).map((f) => `${f}:1: a build script that the proof does not read`),
    ...ANDROID_SCRIPTS.flatMap((f) => {
      const text = scanKotlin(readFileSync(path.join(root, f), 'utf8'), f).masked;
      return [...text.matchAll(GRADLE_REFUSED)].map((m) => `${f}:${lineAt(text, m.index)}: ${m[0]} takes in a file that could hold a text, or makes one`);
    }),
  ];
}

/** Every platform of the example, and what it shows. */
export const PLATFORMS: Record<string, (root: string) => Shown[]> = { web: webCopy, ios: iosCopy, android: androidCopy };
