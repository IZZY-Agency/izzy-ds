// Plan 6 Task 4: the render matrix (spec §7.1) and its @Preview annotation.
import { describe, expect, it } from 'vitest';
import { androidOutputOptionsSchema } from '../../../src/adapters/android/options.js';
import { PSEUDO_LOCALE_ENGINE, RTL_LANGUAGES, RTL_LANGUAGES_ICU, RTL_SCRIPTS, androidQualifier, buildRenderMatrix, canonicalLocale, directionOf, renderMatrixKt } from '../../../src/adapters/android/tokens/matrix.js';
import { kotlinString } from '../../../src/core/escape.js';
import { androidConfig, fixtureSet } from './fixtures.js';

const options = (over: Record<string, unknown> = {}) => androidOutputOptionsSchema.parse(over);
const PR9 = [
  'izzy.dark.ltr.default.en',
  'izzy.dark.ltr.default.en-XA',
  'izzy.dark.ltr.largest.en',
  'izzy.dark.rtl.default.ar-XB',
  'izzy.dark.rtl.largest.ar-XB',
  'izzy.light.ltr.default.en',
  'izzy.light.ltr.largest.en',
  'izzy.light.rtl.default.ar-XB',
  'izzy.light.rtl.largest.ar-XB',
];
// What DsTheme follows in Studio for the ordinary light/dark sets below (model.system).
const STUDIO = { light: 'light', dark: 'dark' } as const;
const prKeys = (m: ReturnType<typeof buildRenderMatrix>) => m.configs.filter((c) => c.tiers.includes('pr')).map((c) => c.key).sort();

describe('androidQualifier', () => {
  it('turns BCP 47 tags into resource qualifiers', () => {
    expect(androidQualifier('fr')).toBe('fr');
    expect(androidQualifier('fr-CA')).toBe('fr-rCA');
    expect(androidQualifier('ar-XB')).toBe('ar-rXB');
    expect(androidQualifier('en-XA')).toBe('en-rXA');
    expect(androidQualifier('es-419')).toBe('b+es+419'); // K10: the legacy -r form takes a two-letter region only
    expect(androidQualifier('zh-Hant-TW')).toBe('b+zh+Hant+TW');
    expect(androidQualifier('sr-Latn')).toBe('b+sr+Latn');
    expect(() => androidQualifier('not a tag')).toThrow();
  });

  // Fixed expectations, the same on every Node and every ICU.
  it.each([
    ...['ar', 'ckb', 'dv', 'fa', 'he', 'ks', 'ps', 'sd', 'syr', 'ug', 'ur', 'yi'].map((c) => [c, 'rtl']),
    ...['de', 'el', 'en', 'es', 'fr', 'hi', 'id', 'ja', 'ko', 'ku', 'pl', 'pt', 'ru', 'sw', 'th', 'tr', 'uk', 'vi', 'zh'].map((c) => [c, 'ltr']),
  ])('%s is %s', (code, direction) => {
    expect(directionOf(code!)).toBe(direction);
  });

  it('knows the RTL languages as ICU does: ku is Latin, Sorani ckb is Arabic; the legacy codes follow ICU', () => {
    expect(directionOf('ku')).toBe('ltr');
    expect(directionOf('ckb')).toBe('rtl');
    expect(directionOf('ckb-IQ')).toBe('rtl');
    for (const c of ['ar', 'dv', 'fa', 'he', 'iw', 'ji', 'ks', 'ps', 'sd', 'syr', 'ug', 'ur', 'yi']) expect([c, RTL_LANGUAGES.includes(c)]).toEqual([c, true]);
    expect(RTL_LANGUAGES.includes('in')).toBe(false); // legacy Indonesian: Latin
    expect([...RTL_LANGUAGES]).toEqual([...RTL_LANGUAGES].sort());
  });

  // The sweep compares with the generator's own data, so it runs on that ICU version only; elsewhere a mismatch says
  // nothing about the change under test.
  const sweepName = `RTL_LANGUAGES agrees with ICU over every two- and three-letter code, in both directions (runs on ICU ${RTL_LANGUAGES_ICU} only; this is ICU ${process.versions.icu})`;
  it.skipIf(process.versions.icu !== RTL_LANGUAGES_ICU)(sweepName, () => {
    // The same candidate set the list was generated from: aa..zz and aaa..zzz, each maximised to its likely script.
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const disagree: string[] = [];
    for (const x of letters) {
      for (const y of letters) {
        for (const code of [x + y, ...[...letters].map((z) => x + y + z)]) {
          let script: string | undefined;
          try {
            script = new Intl.Locale(code).maximize().script;
          } catch {
            continue;
          }
          const icu = script !== undefined && RTL_SCRIPTS.includes(script);
          if (icu !== RTL_LANGUAGES.includes(code)) disagree.push(`${code}: list ${RTL_LANGUAGES.includes(code) ? 'rtl' : 'ltr'}, ICU ${process.versions.icu} ${icu ? 'rtl' : 'ltr'} (${script})`);
        }
      }
    }
    expect(disagree).toEqual([]);
  });
});

describe('buildRenderMatrix', () => {
  it('one brand, dark and light', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light'] }), androidConfig(), options());
    expect(m.version).toBe(1);
    expect(m.defaultBrand).toBe('izzy');
    expect(m.brands).toEqual(['izzy']);
    expect(m.appearances).toEqual(['dark', 'light']);
    expect(prKeys(m)).toEqual(PR9);
    const nightlyOnly = m.configs.filter((c) => !c.tiers.includes('pr')).map((c) => c.key).sort();
    expect(nightlyOnly).toEqual(['izzy.dark.ltr.default.fr', 'izzy.dark.ltr.largest.fr', 'izzy.light.ltr.default.en-XA', 'izzy.light.ltr.default.fr', 'izzy.light.ltr.largest.fr']);
    expect(m.configs).toHaveLength(14);
    expect(m.configs.every((c) => c.tiers.includes('nightly'))).toBe(true);
    const c = m.configs.find((x) => x.key === 'izzy.dark.rtl.largest.ar-XB')!;
    expect(c).toEqual({
      key: 'izzy.dark.rtl.largest.ar-XB',
      config: { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'ar-XB' },
      qualifier: 'ar-rXB',
      fontScale: 2,
      night: true,
      tiers: ['pr', 'nightly'],
      screenshotEngine: PSEUDO_LOCALE_ENGINE,
    });
  });

  it('two brands and three appearances', () => {
    const m = buildRenderMatrix(fixtureSet(), androidConfig(), options());
    expect(prKeys(m)).toEqual(PR9);
    expect(m.configs).toHaveLength(42);
    for (const b of ['izzy', 'beta']) for (const a of ['dark', 'light', 'high-contrast']) expect(m.configs.some((c) => c.config.brand === b && c.config.appearance === a)).toBe(true);
    const hc = m.configs.find((c) => c.key === 'beta.high-contrast.ltr.largest.fr')!;
    expect(hc.night).toBe(false);
    expect(hc.tiers).toEqual(['nightly']);
    expect(new Set(m.configs.map((c) => c.key)).size).toBe(42);
  });

  it('dark-only gives 5 PR keys', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig(), options());
    expect(prKeys(m)).toEqual(PR9.filter((k) => k.startsWith('izzy.dark.')));
  });

  it('prAppearances with none in the set falls back to the default appearance', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light'] }), androidConfig(), options({ prAppearances: ['sepia'] }));
    expect(prKeys(m)).toEqual(PR9.filter((k) => k.startsWith('izzy.dark.')));
  });

  it('output options brands narrow the matrix', () => {
    const m = buildRenderMatrix(fixtureSet(), androidConfig(), options({ brands: ['izzy'] }));
    expect(m.brands).toEqual(['izzy']);
    expect(m.configs.some((c) => c.config.brand === 'beta')).toBe(false);
  });

  it('pseudo-locale configs use PSEUDO_LOCALE_ENGINE, the rest jvm', () => {
    const m = buildRenderMatrix(fixtureSet(), androidConfig(), options());
    for (const c of m.configs) {
      expect(c.screenshotEngine).toBe(c.config.locale === 'ar-XB' || c.config.locale === 'en-XA' ? PSEUDO_LOCALE_ENGINE : 'jvm');
    }
  });

  it('a real RTL locale renders right to left', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig({ locales: ['en', 'ar-EG'] }), options());
    expect(m.configs.map((c) => c.key)).toContain('izzy.dark.rtl.largest.ar-EG');
    expect(m.configs.find((c) => c.config.locale === 'ar-EG')!.qualifier).toBe('ar-rEG');
  });
});

describe('renderMatrixKt', () => {
  it('escapes the brand in name and group', () => {
    const odd = 'q"\\$x\n'; // test input: a brand id holding a quote, a backslash, a dollar and a newline
    const m = buildRenderMatrix(fixtureSet({ brands: [odd], appearances: ['dark'] }), androidConfig(), options());
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark');
    expect(kt).toContain(`group = ${kotlinString(`${odd}/dark`)}`);
    expect(kt.split('\n').filter((l) => l.startsWith('@Preview')).every((l) => l.endsWith(')'))).toBe(true);
  });

  // Issue #105 (M03): Studio applies no brand or high-contrast override, so a label naming a brand or an appearance Studio
  // does not show says what Studio shows; `name` stays the matrix key the rendered stage reads.
  const groupOf = (kt: string, key: string) => kt.split('\n').find((l) => l.startsWith(`@Preview(name = "${key}"`))?.match(/group = ("(?:[^"\\]|\\.)*")/)?.[1];

  it('says which appearance Studio shows when the group names another (light/dark follow the system)', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light', 'high-contrast'] }), androidConfig(), options());
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', { light: 'light', dark: 'dark' }, 'dark');
    expect(groupOf(kt, 'izzy.high-contrast.ltr.default.en')).toBe(kotlinString('izzy/high-contrast (Studio: izzy/light)'));
    expect(groupOf(kt, 'izzy.dark.ltr.default.en')).toBe(kotlinString('izzy/dark'));
    expect(groupOf(kt, 'izzy.light.ltr.default.en')).toBe(kotlinString('izzy/light'));
  });

  it('names the default appearance when Studio cannot follow the system', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'high-contrast'] }), androidConfig(), options());
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', { light: null, dark: 'dark' }, 'dark');
    expect(groupOf(kt, 'izzy.high-contrast.ltr.default.en')).toBe(kotlinString('izzy/high-contrast (Studio: izzy/dark)'));
    expect(groupOf(kt, 'izzy.dark.ltr.default.en')).toBe(kotlinString('izzy/dark'));
  });

  it('says which brand Studio shows when the group names another brand', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy', 'beta'], appearances: ['dark', 'light'] }), androidConfig(), options({ brands: ['izzy', 'beta'] }));
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark');
    expect(groupOf(kt, 'beta.dark.ltr.default.en')).toBe(kotlinString('beta/dark (Studio: izzy/dark)'));
    expect(groupOf(kt, 'beta.light.ltr.default.en')).toBe(kotlinString('beta/light (Studio: izzy/light)'));
    expect(groupOf(kt, 'izzy.dark.ltr.default.en')).toBe(kotlinString('izzy/dark'));
  });

  it('stacks one @Preview per jvm config on DsMatrix', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light'] }), androidConfig(), options());
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark');
    expect(kt).toContain('package agency.izzy.ds.tokens\n');
    expect(kt).toContain('import android.content.res.Configuration');
    expect(kt).toContain('import androidx.compose.ui.tooling.preview.Preview');
    expect(kt).toContain('annotation class DsMatrix');
    expect(kt).toContain(
      '@Preview(name = "izzy.dark.ltr.largest.en", group = "izzy/dark", locale = "en", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)',
    );
    expect(kt).toContain(
      '@Preview(name = "izzy.light.ltr.default.fr", group = "izzy/light", locale = "fr", fontScale = 1f, uiMode = Configuration.UI_MODE_NIGHT_NO or Configuration.UI_MODE_TYPE_NORMAL)',
    );
    if (PSEUDO_LOCALE_ENGINE === 'jvm') {
      expect(kt).toContain(
        '@Preview(name = "izzy.dark.rtl.largest.ar-XB", group = "izzy/dark", locale = "ar-rXB", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)',
      );
      expect(kt.match(/@Preview\(/g)).toHaveLength(14);
    } else {
      expect(kt).not.toContain('locale = "ar-rXB"');
      expect(kt).not.toContain('locale = "en-rXA"');
    }
  });
});

// The review of PR #101 (K10-K12).
describe('K10: Android qualifiers', () => {
  it('the legacy -r form only for a two-letter language with a two-letter region; everything else is b+', () => {
    // developer.android.com, "Providing resources": language and an optional two-letter region (preceded by r), or b+ BCP 47
    expect(androidQualifier('es-419')).toBe('b+es+419');
    expect(androidQualifier('az-Arab')).toBe('b+az+Arab');
    expect(androidQualifier('ca-ES-valencia')).toBe('b+ca+ES+valencia');
    expect(androidQualifier('fil-PH')).toBe('b+fil+PH');
    expect(androidQualifier('fil')).toBe('b+fil');
    expect(androidQualifier('pt-BR')).toBe('pt-rBR');
    expect(androidQualifier('de')).toBe('de');
  });

  it('a numeric region reaches the matrix as b+ in Kotlin and JSON', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig({ locales: ['en', 'es-419'] }), options());
    expect(m.configs.find((c) => c.config.locale === 'es-419')!.qualifier).toBe('b+es+419');
    expect(renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark')).toContain('locale = "b+es+419"');
  });
});

describe('K11: direction from the script, else the language', () => {
  it('a script subtag decides: az-Arab is rtl, uz-Latn ltr; else the language list', () => {
    expect(directionOf('az-Arab')).toBe('rtl');
    expect(directionOf('uz-Latn')).toBe('ltr');
    expect(directionOf('ar-Latn')).toBe('ltr');
    expect(directionOf('ar-EG')).toBe('rtl');
    expect(directionOf('fr')).toBe('ltr');
  });

  it('RTL_SCRIPTS agrees with ICU (the library Android takes layout direction from) on every listed and on common scripts', () => {
    const icu = (tag: string) => {
      const l = new Intl.Locale(tag) as Intl.Locale & { getTextInfo?: () => { direction: string }; textInfo?: { direction: string } };
      return (l.getTextInfo ? l.getTextInfo() : l.textInfo!).direction;
    };
    for (const s of RTL_SCRIPTS) expect([s, icu(`und-${s}`)]).toEqual([s, 'rtl']);
    for (const s of ['Latn', 'Cyrl', 'Grek', 'Hans', 'Hant', 'Deva', 'Thai', 'Kore', 'Jpan', 'Ethi', 'Armn', 'Geor', 'Aran']) {
      expect([s, RTL_SCRIPTS.includes(s), icu(`und-${s}`)]).toEqual([s, false, 'ltr']);
    }
  });

  it('az-Arab renders rtl in the Kotlin preview name and the JSON key, with the qualifier unchanged', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig({ locales: ['en', 'az-Arab'] }), options());
    const keys = m.configs.map((c) => c.key);
    expect(keys).toContain('izzy.dark.rtl.default.az-Arab');
    expect(keys).not.toContain('izzy.dark.ltr.default.az-Arab');
    expect(renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark')).toContain('@Preview(name = "izzy.dark.rtl.default.az-Arab"');
  });
});

describe('K12: locale ids without regard to case', () => {
  it('canonicalLocale spells each subtag the canonical way', () => {
    expect(canonicalLocale('EN-xa')).toBe('en-XA');
    expect(canonicalLocale('zh-hant-tw')).toBe('zh-Hant-TW');
    expect(canonicalLocale('ES-419')).toBe('es-419');
  });

  it('a pseudo-locale named among the locales in any case is not rendered twice (the config schema already refuses a case duplicate)', () => {
    const config = androidConfig({ sourceLocale: 'en', locales: ['en', 'ar-XB', 'EN-xa', 'fr'] }); // test input
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), config, options());
    const keys = m.configs.map((c) => c.key);
    expect(new Set(keys.map((k) => k.toLowerCase())).size).toBe(keys.length);
    expect(keys).toEqual([
      'izzy.dark.ltr.default.en',
      'izzy.dark.ltr.largest.en',
      'izzy.dark.rtl.default.ar-XB',
      'izzy.dark.rtl.largest.ar-XB',
      'izzy.dark.ltr.default.en-XA',
      'izzy.dark.ltr.default.fr',
      'izzy.dark.ltr.largest.fr',
    ]);
    for (const c of m.configs.filter((c) => c.config.locale === 'en-XA' || c.config.locale === 'ar-XB')) expect(c.screenshotEngine).toBe(PSEUDO_LOCALE_ENGINE);
  });

  it('a non-canonical spelling is written canonically', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig({ locales: ['en', 'pt-br'] }), options()); // test input
    expect(m.configs.map((c) => c.key)).toContain('izzy.dark.ltr.default.pt-BR');
    expect(m.configs.find((c) => c.config.locale === 'pt-BR')!.qualifier).toBe('pt-rBR');
  });
});

// The second review of PR #101 (M04, M08).
//
// The qualifier's grammar is aapt2's: AOSP frameworks/base libs/androidfw/Locale.cpp, LocaleValue::InitFromBcp47TagImpl.
// A b+ qualifier is a language, then a script, a region and one variant, at most four subtags; a fifth fails the parse,
// and a shorter extension would be read into those fields. So no extension or private-use subtag reaches it.
describe('M04: script and region are read from their BCP 47 positions, never from an extension', () => {
  it.each([
    // [test input, canonical, qualifier, direction]
    ['ar-EG-u-nu-latn', 'ar-EG-u-nu-latn', 'b+ar+EG', 'rtl'], // Arabic with Latin digits
    ['AR-eg-U-NU-LATN', 'ar-EG-u-nu-latn', 'b+ar+EG', 'rtl'],
    ['sr-Latn-RS-u-ca-gregory', 'sr-Latn-RS-u-ca-gregory', 'b+sr+Latn+RS', 'ltr'],
    ['ar-x-latn', 'ar-x-latn', 'b+ar', 'rtl'], // private use
    ['en-x-Arab-GB', 'en-x-arab-gb', 'b+en', 'ltr'],
    ['az-Arab-t-ru-cyrl', 'az-Arab-t-ru-cyrl', 'b+az+Arab', 'rtl'],
    ['ca-ES-valencia-u-nu-latn', 'ca-ES-valencia-u-nu-latn', 'b+ca+ES+valencia', 'ltr'],
    ['sl-rozaj-biske', 'sl-rozaj-biske', 'b+sl+rozaj', 'ltr'], // aapt2 holds one variant
    ['de-1901', 'de-1901', 'b+de+1901', 'ltr'],
  ])('%s', (tag, canonical, qualifier, direction) => {
    expect([canonicalLocale(tag), androidQualifier(tag), directionOf(tag)]).toEqual([canonical, qualifier, direction]);
  });

  it('keeps the tag as written: no CLDR alias replaces a subtag', () => {
    expect(canonicalLocale('iw')).toBe('iw');
    expect(canonicalLocale('sh')).toBe('sh');
  });

  it('the row keeps the whole tag in its key and says what the rendering does not apply, in the JSON and the Kotlin', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), androidConfig({ locales: ['en', 'ar-EG-u-nu-latn'] }), options()); // test input
    const row = m.configs.find((c) => c.key === 'izzy.dark.rtl.default.ar-EG-u-nu-latn')!;
    expect(row.config.locale).toBe('ar-EG-u-nu-latn');
    expect(row.qualifier).toBe('b+ar+EG');
    const note = 'the rendering does not apply -u-nu-latn: an Android qualifier holds a language, script, region and one variant';
    expect(row.note).toBe(note);
    expect(m.configs.filter((c) => c.config.locale !== 'ar-EG-u-nu-latn').every((c) => !('note' in c))).toBe(true);
    expect(renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark')).toContain(`// ${row.key}: ${note}\n@Preview(name = "${row.key}", group = "izzy/dark", locale = "b+ar+EG",`);
  });
});

describe('M08: a right-to-left source locale', () => {
  it('both source rows are rtl, with the qualifier in the JSON and the Kotlin', () => {
    const config = androidConfig({ sourceLocale: 'ar-EG', locales: ['ar-EG'] }); // test input
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark'] }), config, options());
    const source = m.configs.filter((c) => c.config.locale === 'ar-EG');
    expect(source.map((c) => [c.key, c.config.direction, c.qualifier])).toEqual([
      ['izzy.dark.rtl.default.ar-EG', 'rtl', 'ar-rEG'],
      ['izzy.dark.rtl.largest.ar-EG', 'rtl', 'ar-rEG'],
    ]);
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens', STUDIO, 'dark');
    for (const c of source) expect(kt).toContain(`@Preview(name = "${c.key}", group = "izzy/dark", locale = "ar-rEG"`);
  });
});
