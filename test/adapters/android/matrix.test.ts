// Plan 6 Task 4: the render matrix (spec §7.1) and its @Preview annotation.
import { describe, expect, it } from 'vitest';
import { androidOutputOptionsSchema } from '../../../src/adapters/android/options.js';
import { PSEUDO_LOCALE_ENGINE, RTL_LANGUAGES, androidQualifier, buildRenderMatrix, renderMatrixKt } from '../../../src/adapters/android/tokens/matrix.js';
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
const prKeys = (m: ReturnType<typeof buildRenderMatrix>) => m.configs.filter((c) => c.tiers.includes('pr')).map((c) => c.key).sort();

describe('androidQualifier', () => {
  it('turns BCP 47 tags into resource qualifiers', () => {
    expect(androidQualifier('fr')).toBe('fr');
    expect(androidQualifier('fr-CA')).toBe('fr-rCA');
    expect(androidQualifier('ar-XB')).toBe('ar-rXB');
    expect(androidQualifier('en-XA')).toBe('en-rXA');
    expect(androidQualifier('es-419')).toBe('es-r419');
    expect(androidQualifier('zh-Hant-TW')).toBe('b+zh+Hant+TW');
    expect(androidQualifier('sr-Latn')).toBe('b+sr+Latn');
    expect(() => androidQualifier('not a tag')).toThrow();
  });

  it('knows the RTL languages', () => {
    expect(RTL_LANGUAGES).toEqual(['ar', 'dv', 'fa', 'he', 'iw', 'ku', 'ps', 'sd', 'ug', 'ur', 'yi']);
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
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens');
    expect(kt).toContain(`group = ${kotlinString(`${odd}/dark`)}`);
    expect(kt.split('\n').filter((l) => l.startsWith('@Preview')).every((l) => l.endsWith(')'))).toBe(true);
  });

  it('stacks one @Preview per jvm config on DsMatrix', () => {
    const m = buildRenderMatrix(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light'] }), androidConfig(), options());
    const kt = renderMatrixKt(m, 'agency.izzy.ds.tokens');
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
