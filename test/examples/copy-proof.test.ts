// The example's texts and links are izzy.agency's own (issue #180). The site's repository is private, so the proof is a
// fixture: test/fixtures/izzy-site-copy.json holds the SHA-256 of each value at the pinned commit, and where it is there.
// Without the site's checkout (CI, a fork, most machines) every platform's texts and links are checked against the
// fixture. With IZZY_SITE set to a checkout (any HEAD; only read), the fixture itself is checked against the site too.
// A new text, or a newer COMMIT, needs the fixture written again, from the site and never by hand:
//   UPDATE_SITE_COPY=1 IZZY_SITE=<checkout> npx vitest run test/examples/copy-proof.update.test.ts
// The web pages as built are checked in izzy-site.slow.test.ts.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANDROID_SCRIPTS, EXAMPLE, PLATFORMS, androidCopy, androidUnlisted, iosCopy, iosUnlisted, webCopy } from '../support/example-copy.js';
import { COMMIT, FIXTURE, LOCALES, ROUTE_FILES, buildFixture, parseFixture, renderFixture, siteAt, unproven, unused, updateFixture, valueAt, type Locale, type Shown } from '../support/site-copy.js';
import { packageRoot } from '../../src/core/package-root.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';
import { git, initRepo, isolateGit } from '../support/git.js';

const SITE = process.env.IZZY_SITE;
const HOW = "not in the fixture, so not proven to be the site's; a new text of the site needs the fixture written again (the command is at the top of this file)";
const platforms = Object.entries(PLATFORMS);
const shownByAll = (): Shown[] => platforms.flatMap(([, list]) => list(EXAMPLE));

/** The committed file, read once before any test: what is checked is never what this run wrote. */
const committed = readFileSync(FIXTURE, 'utf8');
const fixture = parseFixture(committed);

describe('the fixture', () => {
  it('names the commit and, for every key in en and fr, a place in the site and a SHA-256', () => {
    expect(fixture.commit).toBe(COMMIT);
    expect(COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(fixture.entries).length).toBeGreaterThan(0);
    for (const [key, entry] of Object.entries(fixture.entries)) {
      expect(Object.keys(entry), key).toEqual([...LOCALES]);
      for (const l of LOCALES) {
        const { sha256: hash, ...source } = entry[l]!;
        expect(hash, `${key} ${l}`).toMatch(/^sha256:[0-9a-f]{64}$/);
        // a JSON value, a named place in a source file, a page, or a page of a slug
        expect(['file,pointer', 'file,selector', 'page', 'file,page,pointer'], `${key} ${l}`).toContain(Object.keys(source).sort().join());
      }
    }
  });

  it('has no entry that no platform uses', () => {
    expect(unused(shownByAll(), fixture)).toEqual([]);
  });

  it("names the same site file and pointer as the iOS example's copy-sources.json", () => {
    type Sources = { commit: string; strings: Record<string, Record<string, { file: string; pointer: string }>> };
    const ios = JSON.parse(readFileSync(path.join(EXAMPLE, 'ios/copy-sources.json'), 'utf8')) as Sources;
    const { commit, entries } = fixture;
    expect(ios.commit).toBe(commit);
    for (const [key, entry] of Object.entries(ios.strings)) {
      for (const l of LOCALES) {
        const { file, pointer } = entry[l]!;
        expect(entries[key]?.[l], `${key} ${l}`).toMatchObject({ file, pointer });
      }
    }
  });
});

// Every changed file here is a test input made from the committed one.
describe('reading the fixture', () => {
  const entry = '"page": "src/pages/en/about.astro"';
  it.each([
    ['a key twice', '"nav.blog": {', '"nav.blog": {}, "nav.blog": {', 'duplicate-key'],
    ['a member it does not know', '"commit":', '"note": "Everything", "commit":', 'note'],
    ['a text beside a hash', entry, `${entry}, "text": "ABOUT"`, 'link.about'],
    ['a path out of the site', entry, '"page": "src/pages/../../about.astro"', 'link.about'],
    ['an absolute path', entry, '"page": "/src/pages/en/about.astro"', 'link.about'],
    ['an unknown selector', '"selector": "langSwitcher.en"', '"selector": "switchToEnglish[^>]*>"', 'nav.languageCode.en'],
    ['a selector of another file', '"file": "src/components/LangSwitcher.astro",\n        "selector": "langSwitcher.en"', '"file": "src/components/Other.astro",\n        "selector": "langSwitcher.en"', 'nav.languageCode.en'],
    ['a hash of another kind', '"sha256": "sha256:', '"sha256": "md5:', 'sha256'],
  ])('refuses %s', (_what, from, to, message) => {
    expect(committed).toContain(from);
    expect(() => parseFixture(committed.replace(from, () => to))).toThrow(message);
  });
});

describe('writing the fixture', () => {
  const target = () => {
    const file = path.join(tempDir('izzy-copy-proof-'), 'fixture.json');
    writeFileSync(file, 'as committed');
    return file;
  };
  // this repository is a real one without the site's commit, so generating from it fails
  it.each([
    ['in CI, even with a checkout', { CI: 'true', IZZY_SITE: packageRoot() }, 'never in CI'],
    ['in GitHub Actions, where a step has unset CI', { GITHUB_ACTIONS: 'true', IZZY_SITE: packageRoot() }, 'never in CI'],
    ['without a checkout', {}, 'needs IZZY_SITE'],
    ['from a repository that lacks the commit', { IZZY_SITE: packageRoot() }, 'has no commit'],
  ])('is refused %s, and the file stays as it was', (_what, env, message) => {
    const file = target();
    expect(() => updateFixture(file, shownByAll(), env)).toThrow(message);
    expect(readFileSync(file, 'utf8')).toBe('as committed');
  });
});

describe.each(platforms)('%s, against the fixture (no checkout needed)', (_platform, list) => {
  it('every text and link has the hash of the site value', () => {
    const shown = list(EXAMPLE);
    expect(shown.length).toBeGreaterThan(0);
    expect(unproven(shown, fixture), HOW).toEqual([]);
  });

  it('a change of one character of any one of them is found', () => {
    for (const s of list(EXAMPLE)) {
      const changed = { ...s, value: `${s.value.slice(0, -1)}${s.value.endsWith('x') ? 'y' : 'x'}` };
      expect(unproven([changed], fixture).join('\n'), `${s.key} ${s.locale} in ${s.where}`).toContain("is not the site's");
    }
  });
});

describe('what the platforms hold', () => {
  it('web: all 27 catalog strings, each service with its number, and the links, in both locales', () => {
    const keys = new Set(webCopy(EXAMPLE).map((s) => s.key));
    const catalog = JSON.parse(readFileSync(path.join(EXAMPLE, 'web/src/i18n/en.json'), 'utf8')) as Record<string, string>;
    for (const k of Object.keys(catalog)) expect(keys, k).toContain(k);
    for (const k of ['service.001.num', 'service.016.title', 'service.016.subtitle', 'nav.languageCode.en', 'nav.languageCode.fr']) expect(keys).toContain(k);
    expect([...keys].filter((k) => /^link\.(?!service\.)/.test(k)).sort()).toEqual(['about', 'blog', 'caseStudies', 'contact', 'home', 'products'].map((k) => `link.${k}`));
    expect([...keys].filter((k) => k.startsWith('link.service.'))).toHaveLength(12);
  });

  it('iOS: all String Catalog strings, each service with its number, and the links, in both locales', () => {
    const keys = new Set(iosCopy(EXAMPLE).map((s) => s.key));
    const catalog = JSON.parse(readFileSync(path.join(EXAMPLE, 'ios/IzzyExample/Localizable.xcstrings'), 'utf8')) as { strings: object };
    for (const k of Object.keys(catalog.strings)) expect(keys, k).toContain(k);
    expect([...keys].filter((k) => k.startsWith('link.'))).toHaveLength(13);
    expect([...keys].filter((k) => /^service\.\d{3}\.num$/.test(k))).toHaveLength(12);
  });

  it('iOS: every string literal of the Swift sources is a key, a proven link or a known name, each in its place, and no address is built', () => {
    expect(iosUnlisted(EXAMPLE)).toEqual([]);
  });

  it('Android: every string resource but the pattern, each service with its number, and the links, in both locales', () => {
    const shown = androidCopy(EXAMPLE);
    const keys = new Set(shown.map((s) => s.key));
    const source = JSON.parse(readFileSync(path.join(EXAMPLE, 'android/content-source.json'), 'utf8')) as { strings: Record<string, string> };
    for (const k of Object.values(source.strings)) expect(keys, k).toContain(k);
    for (const k of ['app.name', 'nav.languageCode.en', 'nav.languageCode.fr']) expect(keys).toContain(k);
    expect([...keys].filter((k) => k.startsWith('link.'))).toHaveLength(13);
    expect([...keys].filter((k) => /^service\.\d{3}\.(num|title|subtitle)$/.test(k))).toHaveLength(36);
    // the pattern of the card link's name is no text of the site, so it is left out, and nothing else is
    const names = readFileSync(path.join(EXAMPLE, 'android/app/src/main/res/values/strings.xml'), 'utf8').match(/<string name=/g)!.length;
    expect([...keys].filter((k) => !/^(link|service)\./.test(k))).toHaveLength(names - 1);
  });

  it('Android: every string literal of the Kotlin sources is a proven link or a known name, each in its place, and no text or address is built', () => {
    expect(androidUnlisted(EXAMPLE)).toEqual([]);
  });
});

// Each case changes one thing in a copy of the example's files (test inputs), then runs the check CI runs.
describe('a change in the example files fails without the checkout', () => {
  const check = (file: string, from: string, to: string): string[] => {
    const root = tempDir('izzy-copy-proof-');
    for (const dir of ['web/src', 'ios/IzzyExample', 'android/app/src', 'android/content-source.json', ...ANDROID_SCRIPTS]) cpSync(path.join(EXAMPLE, dir), path.join(root, dir), { recursive: true });
    const p = path.join(root, file);
    const text = readFileSync(p, 'utf8');
    expect(text.split(from).length, `${from} is once in ${file}`).toBe(2);
    writeFileSync(p, text.replace(from, () => to));
    try {
      return [...platforms.flatMap(([, list]) => unproven(list(root), fixture)), ...iosUnlisted(root), ...androidUnlisted(root)];
    } catch (e) {
      return [(e as Error).message];
    }
  };

  it.each([
    ['web text', 'web/src/i18n/en.json', '"GO HOME"', '"GO HOMF"', 'error.404.goHome en (web'],
    ['web text, only its case', 'web/src/i18n/fr.json', "\"RETOUR À L'ACCUEIL\"", "\"Retour à l'accueil\"", 'error.404.goHome fr (web'],
    ['web service title', 'web/src/content/services/fr.json', '"Audit Agent Readiness"', '"Audit Agent Readinesz"', 'service.002.title fr (web'],
    ['web service number', 'web/src/content/services/en.json', '"num": "016"', '"num": "017"', 'service.017.title en (web'],
    ['web service slug', 'web/src/content/services/fr.json', '"formation-ia"', '"formation-ai"', 'link.service.001 fr (web'],
    ['web service address', 'web/src/i18n/t.ts', '/services/${slug}/`', '/service/${slug}/`', 'link.service.001 en (web'],
    ['web navigation link', 'web/src/components/Navigation.astro', "'etudes-de-cas'", "'etudes-de-caz'", 'link.caseStudies fr (web'],
    ['web navigation contact link', 'web/src/components/Navigation.astro', "site('contact', 'contactez-nous')", "site('contacts', 'contactez-nous')", 'link.contact en (web'],
    ['web origin', 'web/src/components/Navigation.astro', "SITE = 'https://izzy.agency'", "SITE = 'https://izzy.agencx'", 'link.home en (web'],
    ['web page contact link', 'web/src/pages/[locale]/services/index.astro', "'https://izzy.agency/en/contact/'", "'https://izzy.agency/en/contacu/'", 'link.contact en (web/src/pages'],
    ['web gallery contact link', 'web/src/izzy-ds/gallery/Button.astro', "'en/contact'", "'en/contacu'", 'link.contact en (web/src/izzy-ds/gallery'],
    ['iOS text', 'ios/IzzyExample/Localizable.xcstrings', '"GO HOME"', '"GO HOMF"', 'error.404.goHome en (ios'],
    ['iOS service page', 'ios/IzzyExample/Screens/ServicesCatalog.swift', 'fr/services/formation-ia/', 'fr/services/formation-ai/', 'link.service.001 fr (ios'],
    ['iOS service number', 'ios/IzzyExample/Screens/ServicesCatalog.swift', 'num: 16', 'num: 17', 'service 017 has the texts of 016'],
    ['iOS contact link', 'ios/IzzyExample/Support/ContactPage.swift', '/fr/contactez-nous/', '/fr/contactez-nouz/', 'link.contact fr (ios'],
    // a text or link the site never had
    ['web text with no entry', 'web/src/i18n/en.json', '"nav.blog": "BLOG"', '"nav.blog": "BLOG", "nav.jobs": "JOBS"', 'nav.jobs en (web/src/i18n/en.json) has no entry in the fixture'],
    ['web link with no entry', 'web/src/pages/[locale]/services/index.astro', "<Button label={t('contact.cta')} href={contactHref} />", "<Button label={t('contact.cta')} href=\"https://izzy.agency/en/jobs/\" />", 'does not read, so nothing proves it: web/src/pages/[locale]/services/index.astro'],
    ['iOS text outside the catalog', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("Everything")', 'ServicesScreen.swift:11: "Everything"'],
    ['iOS link with no entry', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL(string: "https://izzy.agency/en/jobs/")!', 'does not read, so nothing proves it: ios/IzzyExample/Screens/ServicesScreen.swift'],
    // review 1 of #185: forms of Swift and of a catalog that hid a text or a link
    ['iOS multi-line text', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("""\n    Everything\n    """)', 'ServicesScreen.swift:11: a multi-line string literal'],
    ['iOS text holding a comment sign', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("services // all of them")', 'ServicesScreen.swift:11: "services // all of them"'],
    ['iOS identifier shown as text', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("ds.control.text-field")', 'ServicesScreen.swift:11: "ds.control.text-field"'],
    ['iOS language code shown as text', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("fr")', 'ServicesScreen.swift:11: "fr"'],
    ['iOS key shown as text', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text(verbatim: "services.heading1")', 'ServicesScreen.swift:11: "services.heading1"'],
    ['iOS link shown as text', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("https://izzy.agency/en/contact/")', 'ServicesScreen.swift'],
    ['iOS link changed at run time', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: ContactPage.url.appendingPathComponent("fr")', 'ServicesScreen.swift:21: .appendingPathComponent builds'],
    ['iOS link with a query', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: ContactPage.url.appending(queryItems: [])', 'ServicesScreen.swift:21: .appending(queryItems: builds'],
    ['iOS link from a variable', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL(string: address)!', 'ServicesScreen.swift:21: URL( builds'],
    ['iOS text of another table', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'LocalizedStringResource("services.heading1")', 'LocalizedStringResource("services.heading1", table: "fr")', 'ServicesScreen.swift:11: table: looks a text up'],
    // review 2 of #185: a name of the app's infrastructure used as a text, and an address built in another spelling
    ['iOS text beside a block comment', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text("") /* a */ Text("Everything")', 'ServicesScreen.swift:11: a block comment'],
    ['iOS gallery name outside the gallery', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'IzzyGalleryState("Everything")', 'ServicesScreen.swift:11: "Everything"'],
    ['iOS language code outside its file', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text(Bundle.main.preferredLocalizations.first == "fr" ? a : b)', 'ServicesScreen.swift:11: "fr"'],
    ['iOS digits locale outside its file', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text(Locale(identifier: "en_US_POSIX").identifier)', 'ServicesScreen.swift:11: "en_US_POSIX"'],
    ['iOS test identifier outside its file', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'Text(LocalizedStringResource("services.heading1"))', 'Text(x).accessibilityIdentifier("ds.control.text-field")', 'ServicesScreen.swift:11: "ds.control.text-field"'],
    ['iOS function with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\nfunc IzzyGalleryState(_ title: String) -> Text { Text(verbatim: title) }', 'func IzzyGalleryState declares again'],
    ['iOS type with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\nstruct Locale { let identifier: String }', 'struct Locale declares again'],
    ['iOS alias with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\ntypealias IzzyGalleryState = Text', 'typealias IzzyGalleryState declares again'],
    ['iOS member with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\nextension View { func accessibilityIdentifier(_ title: String) -> Text { Text(verbatim: title) } }', 'func accessibilityIdentifier declares again'],
    ['iOS property in backticks with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\nlet `preferredLocalizations` = [title]', 'let `preferredLocalizations declares again'],
    ['iOS function over two lines with the name of a known one', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'import SwiftUI', 'import SwiftUI\nfunc\n  LocalizedStringResource(_ title: String) -> Text { Text(verbatim: title) }', 'func LocalizedStringResource declares again'],
    ['iOS link with a space before the colon', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: ContactPage.url.appending(component : ContactPage.url.lastPathComponent)', '.appending(component : builds'],
    ['iOS link over two lines', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: ContactPage.url\n  .\n  appending\n  (path: other)', '. appending (path: builds'],
    ['iOS link by a call without a label', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: ContactPage.url.append(other)', '.append builds'],
    ['iOS link by a method taken as a value', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: make(ContactPage.url.appendingPathComponent)', '.appendingPathComponent builds'],
    ['iOS link from its parts', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URLComponents (string: address)!.url!', 'URLComponents builds'],
    ['iOS link beside another', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL (string: address, relativeTo : ContactPage.url)!', 'relativeTo : builds'],
    ['iOS link to a file', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL(fileURLWithPath: address)', 'URL( builds'],
    ['iOS link from a variable, with a space', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL (string: address)!', 'URL ( builds'],
    ['iOS link from variables with the names of the constants', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: URL(string: french ? fr : en)!', 'URL( builds'],
    ['iOS link from a page of variables', 'ios/IzzyExample/Screens/ServicesScreen.swift', 'destination: ContactPage.url', 'destination: SitePage(en: address, fr: address).url', 'SitePage( builds'],
    ['iOS text with a plural', 'ios/IzzyExample/Localizable.xcstrings', '"value" : "GO HOME"\n          }', '"value" : "GO HOME"\n          },\n          "variations" : {}', 'error.404.goHome en in the String Catalog is not one plain text'],
    ['Android text', 'android/app/src/main/res/values/strings.xml', 'GO HOME', 'GO HOMF', 'error.404.goHome en (android'],
    ['Android text with an escaped character', 'android/app/src/main/res/values-fr/strings.xml', 'RETOUR À L\\\'ACCUEIL', 'Retour à l\\\'accueil', 'error.404.goHome fr (android'],
    ['Android service title', 'android/app/src/main/res/values-fr/strings_services.xml', 'Audit Agent Readiness', 'Audit Agent Readinesz', 'service.002.title fr (android'],
    ['Android service number', 'android/app/src/main/res/values/strings_services.xml', '>016<', '>017<', 'service.016.num en (android'],
    ['Android service page', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt', 'fr/services/formation-ia/', 'fr/services/formation-ai/', 'link.service.001 fr (android'],
    ['Android contact link', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ContactLinks.kt', '/fr/contactez-nous/', '/fr/contactez-nouz/', 'link.contact fr (android'],
    ['Android app\'s name', 'android/app/src/main/res/values/strings.xml', '>izzy.agency<', '>izzy.agencx<', 'app.name en (android'],
    ['Android language code', 'android/app/src/main/res/values/strings.xml', '>FR<', '>FRA<', 'nav.languageCode.fr en (android'],
    ['Android text in one locale only', 'android/app/src/main/res/values-fr/strings.xml', '    <string name="not_found_action">RETOUR À L\\\'ACCUEIL</string>\n', '', 'error.404.goHome is shown in en, not in fr'],
    ['Android service with the title of another', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt', 'title = R.string.service_ai_security_title', 'title = R.string.service_branding_title', 'service ai_security has the texts of branding'],
    ['Android service pages swapped by language', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt', 'pageFr else pageEn', 'pageEn else pageFr', 'ServiceCatalog.kt: nothing matches'],
    ['Android service page from a variable', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt', 'pageEn = "https://izzy.agency/en/services/ai-training/",\n        pageFr = "https://izzy.agency/fr/services/formation-ia/"', 'pageEn = one,\n        pageFr = other', 'ServiceEntry( builds'],
    ['Android text with no key', 'android/app/src/main/res/values/strings.xml', '</resources>', '    <string name="jobs">JOBS</string>\n</resources>', 'values/strings.xml:24: jobs has no key'],
    ['Android word in the pattern', 'android/app/src/main/res/values/strings.xml', '%1$s, %2$s', '%1$s, now %2$s', 'values/strings.xml:21: card_link_name is not its two placeholders, each once'],
    ['Android plural', 'android/app/src/main/res/values/strings.xml', '</resources>', '    <plurals name="jobs"><item quantity="other">JOBS</item></plurals>\n</resources>', 'values/strings.xml:24: <plurals name="jobs">'],
    ['Android text with markup', 'android/app/src/main/res/values/strings.xml', 'GO HOME', 'GO <b>HOME</b>', 'values/strings.xml:17: <string name="not_found_action">'],
    ['Android text that names another resource', 'android/app/src/main/res/values/strings.xml', 'GO HOME', '@string/app_name', 'values/strings.xml:17: not_found_action is a reference'],
    ['Android text that Android would trim', 'android/app/src/main/res/values/strings.xml', 'GO HOME', 'GO  HOME', 'values/strings.xml:17: not_found_action holds white space'],
    ['Android text typed in the code', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = "Everything"', 'ServicesScreen.kt:75: "Everything"'],
    ['Android link with no entry', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage("https://izzy.agency/en/jobs/")', 'does not read, so nothing proves it: android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt'],
    ['Android text holding a comment sign', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = "services // all of them"', 'ServicesScreen.kt:75: "services // all of them"'],
    ['Android raw text', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = """Everything"""', 'ServicesScreen.kt:75: a raw string literal'],
    ['Android text with a template', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = "$language now"', 'ServicesScreen.kt:75: a string with a template'],
    ['Android test tag shown as text', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = "services.list"', 'ServicesScreen.kt:75: "services.list"'],
    ['Android language code shown as text', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = "fr"', 'ServicesScreen.kt:75: "fr"'],
    ['Android gallery name outside the gallery', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = DsGalleryEntry("Everything", "default")', 'ServicesScreen.kt:75: "Everything"'],
    ['Android animation\'s name shown as a label', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/DsTextField.kt', 'val note = error ?: supportingText', 'val note = error ?: supportingText\n    DsTextField(label = "border")', 'DsTextField.kt:77: "border"'],
    ['Android\'s own text', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = stringResource(android.R.string.ok)', 'ServicesScreen.kt:75: android.R looks a text up'],
    ['Android text looked up by name', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'text = stringResource(R.string.services_heading)', 'text = LocalContext.current.getString(id)', 'ServicesScreen.kt:75: getString looks a text up'],
    ['Android link put together', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(contactUrl(language) + language)', 'ServicesScreen.kt:101: + builds'],
    ['Android link put together by a call', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(contactUrl(language)\n .\n plus (language))', '. plus changes a text'],
    ['Android link changed at run time', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(contactUrl(language).replace(a, b))', 'ServicesScreen.kt:101: .replace changes a text'],
    ['Android link from its parts', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(Uri.Builder().path(language).build().path!!)', 'ServicesScreen.kt:101: Uri builds'],
    ['Android page changed in a copy', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(serviceCatalog[0].copy(pageEn = language).pageEn)', 'ServicesScreen.kt:101: pageEn builds'],
    ['Android function with the name of a known one', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'package agency.izzy.ds.example.ui.services\n', 'package agency.izzy.ds.example.ui.services\nfun Modifier.testTag(text: String) = this\n', 'fun Modifier.testTag declares again'],
    ['Android import under the name of a known one', 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServicesScreen.kt', 'package agency.izzy.ds.example.ui.services\n', 'package agency.izzy.ds.example.ui.services\nimport other.text as testTag\n', 'import other.text as declares again'],
    ['Android label typed in the manifest', 'android/app/src/main/AndroidManifest.xml', '@string/app_name', 'Everything', 'AndroidManifest.xml:6: android:label="Everything"'],
    ['Android text made by Gradle', 'android/app/build.gradle.kts', 'applicationId =', 'resValue("string", "jobs", "JOBS")\n        applicationId =', 'app/build.gradle.kts:12: resValue'],
  ])('%s', (_what, file, from, to, found) => {
    expect(check(file, from, to).join('\n')).toContain(found);
  });

  // review 1 of the Compose proof: each a form that changed a text or an address and was not seen
  const UI = 'android/app/src/main/kotlin/agency/izzy/ds/example/ui';
  const SCREEN = `${UI}/services/ServicesScreen.kt`;
  const HEADING = 'text = stringResource(R.string.services_heading)';
  const CATALOG = `${UI}/services/ServiceCatalog.kt`;
  const GALLERY = 'android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/ExampleGallery.kt';
  const MANIFEST = 'android/app/src/main/AndroidManifest.xml';
  const PACKAGE = 'package agency.izzy.ds.example.ui.services\n';
  it.each([
    // 1: a text or an address changed by code
    ['a text in lower case', SCREEN, HEADING, `${HEADING}.lowercase()`, 'ServicesScreen.kt:75: text = '],
    ['a text in lower case, on the next line', SCREEN, HEADING, `${HEADING}\n                        ?.let { it }`, 'ServicesScreen.kt:75: text = '],
    ['an operator on a text', SCREEN, HEADING, `${HEADING} - language`, 'ServicesScreen.kt:75: text = '],
    ['an infix call on a text', SCREEN, HEADING, `${HEADING} shout language`, 'ServicesScreen.kt:75: text = '],
    ['a reference to the lookup', SCREEN, HEADING, 'text = run { val f = ::stringResource; f(1) }', 'ServicesScreen.kt:75: text = '],
    ['a parameter cut', `${UI}/components/DsCard.kt`, 'text = title,', 'text = title.dropLast(2),', 'DsCard.kt:108: .dropLast'],
    ['a parameter cut inside a call', `${UI}/components/DsCard.kt`, 'text = title,', 'text = with(title) { substringBefore(num) },', 'DsCard.kt:108: substringBefore'],
    ['a text built by a constructor', `${UI}/components/DsCard.kt`, 'text = title,', 'text = String(title.toCharArray()),', 'DsCard.kt:108: String('],
    ['a second upper case in a component', `${UI}/components/DsButton.kt`, 'text = AnnotatedString(label)', 'text = AnnotatedString(label.toUpperCase(Locale.current))', 'DsButton.kt:153: AnnotatedString'],
    ['an upper case elsewhere', `${UI}/components/DsCard.kt`, 'text = title,', 'text = title.toUpperCase(Locale.current),', 'DsCard.kt:108: .toUpperCase'],
    ['another text for TalkBack than the title drawn', `${UI}/components/DsEmptyState.kt`, 'text = AnnotatedString(title)', 'text = AnnotatedString(message)', 'DsEmptyState.kt:44: AnnotatedString'],
    ['every address cut where it opens', `${UI}/OpenPage.kt`, 'openUri(page)', 'openUri(page.dropLast(2))', 'OpenPage.kt:12: openUri(page.dropLast(2)): a line that'],
    ['an address opened beside the one place', SCREEN, 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openUri(contactUrl(language))', 'ServicesScreen.kt:101: onClick = '],
    ['an address changed where it is handed over', SCREEN, 'uriHandler.openPage(contactUrl(language))', 'uriHandler.openPage(other(contactUrl(language)))', 'ServicesScreen.kt:101: onClick = '],
    // 2: the pattern and the names that are looked up
    ['the pattern shown as a text', SCREEN, HEADING, 'text = stringResource(R.string.card_link_name, language, language)', 'ServicesScreen.kt:75: text = '],
    ['the pattern shown without its texts', SCREEN, HEADING, 'text = stringResource(R.string.card_link_name)', 'ServicesScreen.kt:75: text = '],
    ['the pattern with other texts in its place', `${UI}/components/DsCard.kt`, 'R.string.card_link_name, linkText, title', 'R.string.card_link_name, title, title', 'DsCard.kt:90: val linkName = '],
    ['a text with arguments', SCREEN, HEADING, 'text = stringResource(R.string.services_heading, language)', 'ServicesScreen.kt:75: text = '],
    ['a text of a library', SCREEN, HEADING, 'text = stringResource(R.string.abc_action_bar_home_description)', 'ServicesScreen.kt:75: text = '],
    ['a text by a number of its own', SCREEN, HEADING, 'text = stringResource(id)', 'ServicesScreen.kt:75: text = '],
    ['a resource kept for later', SCREEN, HEADING, 'text = run { val id = R.string.abc_action_bar_home_description; other(id) }', 'ServicesScreen.kt:75: R.string'],
    ['the resources under another name', SCREEN, PACKAGE, `${PACKAGE}val strings = R\n`, 'ServicesScreen.kt:2: R '],
    // 3: look-alikes of what is allowed
    ['a second sum of lists', GALLERY, 'object ExampleGallery', 'fun both(leftEntries: String, rightEntries: String) = leftEntries + rightEntries\nobject ExampleGallery', 'ExampleGallery.kt:20: +'],
    ['a generic function with the name of a known one', SCREEN, HEADING, 'text = object { fun <T> testTag(value: T) = value }.testTag("services.card")', 'ServicesScreen.kt:75: "services.card"'],
    ['a generic function, declared', SCREEN, PACKAGE, `${PACKAGE}fun <T : List<T>> T.testTag(value: T): T = value\n`, 'ServicesScreen.kt:2: fun <T : List<T>> T.testTag declares again'],
    ['a function of an object expression', SCREEN, PACKAGE, `${PACKAGE}val o = object { fun\n stringResource(id: Int) = id }\n`, 'ServicesScreen.kt:2: fun stringResource declares again'],
    ['an extension of a function type', SCREEN, PACKAGE, `${PACKAGE}fun (() -> Unit).testTag(value: Int) = value\n`, 'ServicesScreen.kt:2: fun (() -> Unit).testTag declares again'],
    ['a parameter with the name of a known one', SCREEN, PACKAGE, `${PACKAGE}fun show(testTag: (String) -> String) = testTag\n`, 'ServicesScreen.kt:2: testTag: declares again'],
    ['a test tag on another receiver', SCREEN, HEADING, 'text = shown.testTag("services.card")', 'ServicesScreen.kt:75: "services.card"'],
    ['a gallery name on a receiver', 'android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/CardPreviews.kt', 'DsGalleryEntry("Card", "hover")', 'shown.DsGalleryEntry("Card", "hover")', 'CardPreviews.kt:40: "Card"'],
    // 4 and 15, through the check
    ['a text after a carriage return in a comment', SCREEN, HEADING, `// note\r${HEADING}`, 'ServicesScreen.kt:75: a carriage return with no line feed'],
    // 5: Gradle
    ['another folder of resources', 'android/app/build.gradle.kts', 'dependencies {', 'android.sourceSets.getByName("debug").res.srcDir("brand-res")\n\ndependencies {', 'android/app/build.gradle.kts:24: sourceSets'],
    ['another folder of resources, by the variant', 'android/app/build.gradle.kts', 'dependencies {', 'androidComponents { onVariants { it.sources.res?.addStaticSourceDirectory("brand-res") } }\n\ndependencies {', 'android/app/build.gradle.kts:24: androidComponents'],
    ['a script applied', 'android/app/build.gradle.kts', 'dependencies {', 'apply(from = "brand.gradle.kts")\n\ndependencies {', 'android/app/build.gradle.kts:24: apply takes'],
    ['a script applied in the root build', 'android/build.gradle.kts', 'plugins {', 'apply { from("brand.gradle.kts") }\n\nplugins {', 'android/build.gradle.kts:12: apply takes'],
    ['a text in the build config', 'android/app/build.gradle.kts', 'applicationId =', 'buildConfigField("String", "JOBS", "\\"JOBS\\"")\n        applicationId =', 'android/app/build.gradle.kts:12: buildConfigField'],
    // 6: the manifest
    ['a label of a library', MANIFEST, 'android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:label="@string/abc_action_bar_home_description"', 'AndroidManifest.xml:13: android:label="@string/abc_action_bar_home_description"'],
    ['the pattern as a label', MANIFEST, 'android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:label="@string/card_link_name"', 'AndroidManifest.xml:13: android:label="@string/card_link_name"'],
    ['a label of Android itself', MANIFEST, 'android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:label="@android:string/ok"', 'AndroidManifest.xml:13: android:label="@android:string/ok"'],
    ['a second prefix of the Android names', MANIFEST, '<activity', '<activity xmlns:a="http://schemas.android.com/apk/res/android" a:label="Everything"', 'AndroidManifest.xml:11: xmlns:a='],
    ['a summary typed in', MANIFEST, 'android:name="autoStoreLocales"', 'android:summary=\'Everything\'\n                android:name="autoStoreLocales"', "AndroidManifest.xml:26: android:summary='Everything'"],
    // 7: the pattern's own form
    ['a percent sign after the placeholders', 'android/app/src/main/res/values/strings.xml', '%1$s, %2$s', '%1$s, %2$s%', 'values/strings.xml:21: card_link_name is not its two placeholders, each once'],
    // 14: a refusal after an allowed form of many lines names its own line
    ['a sum after the class of the entries', CATALOG, '/** The curated 12 services', 'val both = one + other\n\n/** The curated 12 services', 'ServiceCatalog.kt:19: +'],
    // review 2, 1: the lines that hold a text or an address are listed, so any change of one is seen
    ['a lookup in parentheses, then changed', SCREEN, HEADING, 'text = (stringResource(R.string.services_heading)).let { java.net.URLEncoder.encode(it, Charsets.UTF_8.name()) }', 'ServicesScreen.kt:75: text = (stringResource(R.string.services_heading)).let { java.net.URLEncoder.encode(it, Charsets.UTF_8.name()) },: a line that shows a text or opens an address changed: check that it shows the catalog\'s text unchanged, then list it'],
    ['and the line that is gone', SCREEN, HEADING, 'text = heading', 'ServicesScreen.kt: text = stringResource(R.string.services_heading), is there 0 times, not 1: a line that shows a text'],
    ['a value in between', SCREEN, '        val direction =', '        val shown = stringResource(R.string.services_heading)\n        val direction =', 'ServicesScreen.kt:59: val shown = stringResource(R.string.services_heading): a line that'],
    ['a card destination changed', SCREEN, 'page = service.page(language),', 'page = service.page(language).let { java.net.URLEncoder.encode(it, Charsets.UTF_8.name()) },', 'ServicesScreen.kt:94: page = service.page(language).let'],
    ['another receiver of the opening call', SCREEN, 'uriHandler.openPage(contactUrl(language))', 'other.openPage(contactUrl(language))', 'ServicesScreen.kt:101: onClick = { other.openPage(contactUrl(language)) },: a line that'],
    ['the handler of the addresses replaced', SCREEN, 'val uriHandler = LocalUriHandler.current', 'val uriHandler = wrap(LocalUriHandler.current)', 'ServicesScreen.kt:46: val uriHandler = wrap(LocalUriHandler.current): a line that'],
    ['a listed line that stands twice', SCREEN, `${HEADING},`, `${HEADING},\n${HEADING},`, 'ServicesScreen.kt:76: text = stringResource(R.string.services_heading),: a line that'],
    ['a lookup over two lines', SCREEN, HEADING, 'text = stringResource(\nR.string.services_heading)', 'ServicesScreen.kt:75: text = stringResource(, whose call does not end on its line'],
    // review 2, 2
    ['a script applied behind a comment', 'android/app/build.gradle.kts', 'dependencies {', 'apply(/* branding */ from = ".branding/copy.gradle.kts")\n\ndependencies {', 'android/app/build.gradle.kts:24: apply takes'],
    // review 2, 6: `%%` is one sign, so what follows it is no placeholder
    ['a placeholder behind a written percent sign', 'android/app/src/main/res/values/strings.xml', '%1$s, %2$s', '%%1$s, %2$s', 'values/strings.xml:21: card_link_name is not its two placeholders, each once'],
    ['a placeholder that stands twice', 'android/app/src/main/res/values/strings.xml', '%1$s, %2$s', '%1$s, %2$s, %1$s', 'values/strings.xml:21: card_link_name is not its two placeholders, each once'],
    // review 2, 8
    ['a prefix that is not ASCII', MANIFEST, '<activity', '<activity xmlns:\u00e9="http://schemas.android.com/apk/res/android" \u00e9:label="Everything"', 'AndroidManifest.xml:11: xmlns:\u00e9='],
    // review 2, 9: a reference to a function that changes a text
    ['a reference to a function', `${UI}/components/DsCard.kt`, 'text = title,', 'text = title.let(String::lowercase),', 'DsCard.kt:108: ::lowercase changes a text'],
    // review 2, 10
    ['an attribute on the table', 'android/app/src/main/res/values/strings.xml', '<resources>', '<resources xmlns:a="b">', 'values/strings.xml:3: not one <resources> of strings'],
  ])('review 1 and 2, Android: %s', (_what, file, from, to, found) => {
    expect(check(file, from, to).join('\n')).toContain(found);
  });

  it.each([
    ['a written percent sign in the pattern', 'android/app/src/main/res/values/strings.xml', '%1$s, %2$s', '%1$s, %2$s%%'],
    ['an allowed form moved to other lines', `${UI}/OpenPage.kt`, 'internal fun', '\n\ninternal fun'],
    ['Windows line ends', SCREEN, HEADING, `// note\r\n                    ${HEADING}`],
    ['a listed line that moved', SCREEN, HEADING, `// note\n\n                      ${HEADING}`],
    ['a name that begins like a function', `${UI}/components/DsCard.kt`, '    val linkText = ', '    val formattedLabel = num\n    val taken = formattedLabel\n    val linkText = '],
  ])('review 1 and 2, Android: %s passes', (_what, file, from, to) => {
    expect(check(file, from, to)).toEqual([]);
  });

  it.each(['android/brand.gradle.kts', 'android/lib/build.gradle', 'web/brand.gradle.kts', '.branding/copy.gradle.kts', 'android/.idea/copy.gradle', 'web/build/copy.gradle.kts'])('a build script that the proof does not know, %s', (added) => {
    const root = tempDir('izzy-copy-proof-');
    for (const dir of ['web/src', 'android/app/src', 'android/content-source.json', ...ANDROID_SCRIPTS]) cpSync(path.join(EXAMPLE, dir), path.join(root, dir), { recursive: true });
    expect(androidUnlisted(root)).toEqual([]);
    mkdirSync(path.dirname(path.join(root, added)), { recursive: true });
    writeFileSync(path.join(root, added), '');
    expect(androidUnlisted(root)).toEqual([`${added}:1: a build script that the proof does not read`]);
  });

  it.each(['fr.xcstrings', 'fr.lproj/Localizable.strings', 'Plural.stringsdict'])('a second table of texts, %s', (table) => {
    const root = tempDir('izzy-copy-proof-');
    cpSync(path.join(EXAMPLE, 'ios/IzzyExample'), path.join(root, 'ios/IzzyExample'), { recursive: true });
    const file = path.join(root, 'ios/IzzyExample', table);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
    expect(() => iosCopy(root)).toThrow(`ios/IzzyExample/${table}: a second file of texts`);
  });

  it.each(['main/res/values-night/strings.xml', 'main/res/values/more.xml', 'main/res/layout/main.xml', 'release/res/values/strings.xml', 'main/java/Main.java', 'main/assets/about.html'])(
    'an Android file that could hold a text and is not read, %s',
    (added) => {
      const root = tempDir('izzy-copy-proof-');
      cpSync(path.join(EXAMPLE, 'android/app/src'), path.join(root, 'android/app/src'), { recursive: true });
      cpSync(path.join(EXAMPLE, 'android/content-source.json'), path.join(root, 'android/content-source.json'));
      const file = path.join(root, 'android/app/src', added);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '');
      expect(() => androidCopy(root)).toThrow(`android/app/src/${added}: a file that the proof does not read`);
    },
  );

  it('nothing changed: nothing found', () => {
    expect(check('web/src/i18n/en.json', '"GO HOME"', '"GO HOME"')).toEqual([]);
  });

  it('a text of one locale only is found', () => {
    const shown = webCopy(EXAMPLE).filter((s) => !(s.key === 'nav.blog' && s.locale === 'fr'));
    expect(unproven(shown, fixture)).toEqual(['nav.blog is shown in en, not in fr']);
  });

  it('an entry whose platform use is gone is found', () => {
    const shown = shownByAll().filter((s) => s.key !== 'link.about');
    expect(unused(shown, fixture)).toEqual(['link.about en', 'link.about fr']);
  });
});

describe('siteAt', () => {
  it('refuses a repository that lacks the commit, and says so', () => {
    // this repository: a real one without the site's commit
    expect(() => siteAt(packageRoot())).toThrow(`has no commit ${COMMIT}: IZZY_SITE must be a checkout of the izzy.agency site that has it`);
  });

  // review 2, 7: on a repository of the test's own (test inputs), since nothing here changes the site's checkout
  describe('reads the commit it is given', () => {
    const FILE = 'src/a name.json';
    const LATIN1 = Buffer.from([0x22, 0xe9, 0x22]);
    beforeEach(isolateGit);
    afterEach(() => void vi.unstubAllEnvs());
    const repository = () => {
      const root = tempDir('izzy-site-at-');
      const put = (text: string | Buffer, file = FILE) => writeFileSync(path.join(root, file), text);
      mkdirSync(path.join(root, 'src'));
      put('"\u00e9t\u00e9"');
      put(LATIN1, 'latin1.json');
      initRepo(root);
      const pin = git(root, 'rev-parse', 'HEAD').trim();
      put('"replaced"');
      git(root, 'commit', '-qam', 'later');
      return { root, pin, later: git(root, 'rev-parse', 'HEAD').trim(), put };
    };

    it('not the working tree, not HEAD, and not a commit or a file that a replace ref puts in its place', () => {
      const { root, pin, later, put } = repository();
      put('"not committed"');
      expect(siteAt(root, pin)(FILE)).toBe('"\u00e9t\u00e9"');
      git(root, 'replace', pin, later);
      expect(git(root, 'show', `${pin}:${FILE}`)).toBe('"replaced"'); // what git alone would read
      expect(siteAt(root, pin)(FILE)).toBe('"\u00e9t\u00e9"');
      git(root, 'replace', '-d', pin);
      git(root, 'replace', git(root, 'rev-parse', `${pin}:${FILE}`).trim(), git(root, 'rev-parse', `${later}:${FILE}`).trim());
      expect(siteAt(root, pin)(FILE)).toBe('"\u00e9t\u00e9"');
    });

    it('and refuses a file that is not UTF-8, or that the commit does not have', () => {
      const { root, pin } = repository();
      expect(() => siteAt(root, pin)('latin1.json')).toThrow('latin1.json is not UTF-8');
      expect(() => siteAt(root, pin)('src/none.json')).toThrow();
    });
  });
});

describe.runIf(SITE)('with the checkout (IZZY_SITE), against the site at the commit', () => {
  it('every fixture hash is the hash of the site value at its place', () => {
    const site = siteAt(SITE!);
    for (const [key, entry] of Object.entries(fixture.entries)) {
      for (const l of LOCALES) expect(entry[l]!.sha256, `${key} ${l}`).toBe(sha256(valueAt(site, entry[l]!)));
    }
  });

  it.each(platforms)('%s: every text and link equals the site value', (_platform, list) => {
    const site = siteAt(SITE!);
    const { entries } = fixture;
    for (const s of list(EXAMPLE)) expect(s.value, `${s.key} ${s.locale} in ${s.where}`).toBe(valueAt(site, entries[s.key]![s.locale as Locale]));
  });

  it('the files that decide which addresses the site serves are the ones a person read', () => {
    const site = siteAt(SITE!);
    for (const [file, hash] of Object.entries(ROUTE_FILES)) expect(sha256(site(file)), `${file} changed: read it again, as ROUTE_FILES says`).toBe(hash);
  });

  it('the committed fixture is exactly what copy-proof.update.test.ts writes', () => {
    expect(committed).toBe(renderFixture(buildFixture(siteAt(SITE!), shownByAll())));
  });
});
