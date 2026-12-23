// The SwiftUI example's copy (Plan 5 Task 12): every String Catalog key names a source in izzy.agency at b078e5c
// (ios/copy-sources.json), the curated 12 services only, no client name, en and fr translated, and the fonts are Plan 4's
// files from examples/izzy/fonts, referenced in place. That the values are the site's own is compared here only with
// IZZY_SITE set to a checkout of the site; without it copy-proof.test.ts proves it against the committed hashes.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse } from '@bacons/xcode/json';
import { describe, expect, it } from 'vitest';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const IOS = path.join(EXAMPLE, 'ios');
const COMMIT = 'b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7';
const LOCALES = ['en', 'fr'] as const;
const NUMS = ['001', '002', '003', '004', '005', '006', '007', '008', '009', '012', '014', '016'];
const LEFT_OUT = ['010', '011', '013', '015'];
const CTA = { en: 'https://izzy.agency/en/contact/', fr: 'https://izzy.agency/fr/contactez-nous/' };

type Source = { file: string; pointer: string };
type Sources = { commit: string; strings: Record<string, Record<string, Source>>; links: Record<string, Record<string, string>> };
type Catalog = { sourceLanguage: string; strings: Record<string, { localizations?: Record<string, { stringUnit?: { state: string; value: string } }> }> };

const json = <T>(p: string) => JSON.parse(readFileSync(p, 'utf8')) as T;
const sources = () => json<Sources>(path.join(IOS, 'copy-sources.json'));
const catalog = () => json<Catalog>(path.join(IOS, 'IzzyExample/Localizable.xcstrings'));
const value = (key: string, locale: string) => catalog().strings[key]?.localizations?.[locale]?.stringUnit?.value;

/** RFC 6901: a JSON pointer's value in a document. */
function at(doc: unknown, pointer: string): unknown {
  if (pointer === '') return doc;
  let cur = doc;
  for (const raw of pointer.slice(1).split('/')) {
    const seg = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    cur = Array.isArray(cur) ? cur[Number(seg)] : (cur as Record<string, unknown> | undefined)?.[seg];
  }
  return cur;
}

describe('the iOS example copy', () => {
  it('records a source for exactly the catalog keys, each with en and fr', () => {
    const s = sources();
    expect(s.commit).toBe(COMMIT);
    expect(s.links.cta).toEqual(CTA);
    expect(Object.keys(s.links).sort()).toEqual(['cta', ...NUMS.map((n) => `service.${n}`)].sort());
    for (const n of NUMS) {
      const link = s.links[`service.${n}`]!;
      expect(Object.keys(link).sort(), n).toEqual([...LOCALES]);
      for (const l of LOCALES) expect(link[l], `${n} ${l}`).toMatch(new RegExp(`^https://izzy\\.agency/${l}/services/[a-z0-9-]+/$`));
    }
    expect(Object.keys(s.strings).sort()).toEqual(Object.keys(catalog().strings).sort());
    for (const [key, entry] of Object.entries(s.strings)) {
      expect(Object.keys(entry).sort(), key).toEqual([...LOCALES]);
      for (const l of LOCALES) {
        expect(typeof entry[l]!.file, `${key} ${l}`).toBe('string');
        expect(entry[l]!.pointer, `${key} ${l}`).toMatch(/^\//);
      }
    }
  });

  it('holds the curated 12 services and no client name', () => {
    const keys = Object.keys(catalog().strings);
    const nums = [...new Set(keys.filter((k) => k.startsWith('service.')).map((k) => k.split('.')[1]))].sort();
    expect(nums).toEqual(NUMS);
    for (const n of NUMS) expect(keys.filter((k) => k.startsWith(`service.${n}.`)).sort()).toEqual([`service.${n}.subtitle`, `service.${n}.title`]);
    for (const n of LEFT_OUT) expect(keys.some((k) => k.startsWith(`service.${n}.`))).toBe(false);
    const names = json<{ names: string[] }>(path.join(import.meta.dirname, '../fixtures/izzy-client-names.json')).names;
    for (const key of keys) {
      for (const l of LOCALES) for (const name of names) expect(value(key, l), `${key} ${l}`).not.toContain(name);
    }
  });

  it("links each service's card to its page, the label from the site's i18n files", () => {
    expect(Object.keys(catalog().strings)).toContain('accordion.viewDetails');
    // Each Service entry of ServicesCatalog.swift names its page in both locales, as copy-sources.json records it.
    const swift = readFileSync(path.join(IOS, 'IzzyExample/Screens/ServicesCatalog.swift'), 'utf8');
    const entries = swift.split('Service(').slice(1);
    const links = sources().links;
    for (const n of NUMS) {
      const entry = entries.find((e) => new RegExp(`^\\s*num: ${Number(n)},`).test(e));
      expect(entry, n).toBeDefined();
      const page = /page: SitePage\(en: "([^"]*)", fr: "([^"]*)"\)/.exec(entry!);
      expect({ en: page?.[1], fr: page?.[2] }, n).toEqual(links[`service.${n}`]);
    }
  });

  it('opens the French page for French and the English one otherwise, for the contact page and every service', () => {
    const swift = (file: string) => readFileSync(path.join(IOS, 'IzzyExample/Support', file), 'utf8');
    const french = 'let french = Bundle.main.preferredLocalizations.first == "fr"';
    const contact = swift('ContactPage.swift');
    expect(contact).toContain(french);
    const urls = /URL\(string: french \? "([^"]*)" : "([^"]*)"\)/.exec(contact);
    expect({ fr: urls?.[1], en: urls?.[2] }).toEqual(sources().links.cta);
    const page = swift('SitePage.swift');
    expect(page).toContain(french);
    expect(page).toContain('URL(string: french ? fr : en)');
  });

  it('has en and fr translated units for every key', () => {
    const c = catalog();
    expect(c.sourceLanguage).toBe('en');
    for (const [key, entry] of Object.entries(c.strings)) {
      for (const l of LOCALES) {
        const unit = entry.localizations?.[l]?.stringUnit;
        expect(unit?.state, `${key} ${l}`).toBe('translated');
        expect(unit?.value, `${key} ${l}`).toBeTruthy();
      }
    }
  });

  it.runIf(process.env.IZZY_SITE)('with the checkout (IZZY_SITE): every value equals the one in izzy.agency at the commit', () => {
    const repo = process.env.IZZY_SITE!;
    const files = new Map<string, unknown>();
    const doc = (file: string) => {
      if (!files.has(file)) files.set(file, JSON.parse(execFileSync('git', ['-C', repo, 'show', `${COMMIT}:${file}`], { encoding: 'utf8' })));
      return files.get(file);
    };
    for (const [key, entry] of Object.entries(sources().strings)) {
      for (const l of LOCALES) {
        const { file, pointer } = entry[l]!;
        expect(value(key, l), `${key} ${l}`).toBe(at(doc(file), pointer));
        const service = /^service\.(\d{3})\./.exec(key);
        if (service) {
          const item = at(doc(file), pointer.slice(0, pointer.lastIndexOf('/'))) as { num?: string };
          expect(item.num, `${key} ${l}`).toBe(service[1]);
        }
      }
    }
    // A service's page, built as the web card builds it (serviceHref in this repository's examples/izzy/web/src/i18n/t.ts) from the site's own slug.
    for (const n of NUMS) {
      for (const l of LOCALES) {
        const items = doc(`src/content/services/${l}.json`) as { num: string; slug: string }[];
        const item = items.find((i) => i.num === n);
        expect(item, `${n} ${l}`).toBeDefined();
        expect(sources().links[`service.${n}`]![l], `${n} ${l}`).toBe(`https://izzy.agency/${l}/services/${item!.slug}/`);
      }
    }
  });

  it("bundles Plan 4's fonts in place, and no font of its own", () => {
    const lock = json<{ files: { path: string }[] }>(path.join(EXAMPLE, 'fonts/fonts.lock.json'));
    const ttf = lock.files.map((f) => f.path).filter((p) => p.endsWith('.ttf'));
    const plist = readFileSync(path.join(IOS, 'IzzyExample-Info.plist'), 'utf8');
    const fonts = /<key>UIAppFonts<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? '';
    const listed = [...fonts.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(0);
    for (const f of listed) expect(ttf).toContain(f);

    type Obj = Record<string, unknown> & { isa?: string; path?: string; children?: string[]; files?: string[]; fileRef?: string };
    const objects = (parse(readFileSync(path.join(IOS, 'IzzyExample.xcodeproj/project.pbxproj'), 'utf8')) as { objects: Record<string, Obj> }).objects;
    const parentDir = new Map<string, string>();
    for (const o of Object.values(objects)) {
      if (o.isa === 'PBXGroup') for (const c of o.children ?? []) parentDir.set(c, o.path ?? '');
    }
    const resources = Object.values(objects).filter((o) => o.isa === 'PBXResourcesBuildPhase').flatMap((o) => o.files ?? []);
    const fontRefs = resources.map((id) => objects[id]!.fileRef!).filter((ref) => /\.(ttf|otf|txt)$/.test(objects[ref]?.path ?? ''));
    expect(fontRefs.length).toBe(lock.files.length);
    for (const ref of fontRefs) {
      const file = path.resolve(IOS, parentDir.get(ref) ?? '', objects[ref]!.path!);
      expect(path.dirname(file), objects[ref]!.path).toBe(path.join(EXAMPLE, 'fonts'));
      expect(existsSync(file), file).toBe(true);
    }

    const own: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name));
        else if (/\.(ttf|otf)$/i.test(e.name)) own.push(path.join(dir, e.name));
      }
    };
    walk(IOS);
    expect(own).toEqual([]);
  });
});
