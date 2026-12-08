// The Android render matrix (Plan 6 Task 4; spec §7.1), generated in the home over the theme's brands. Each app
// narrows it to the brands it ships when it renders (Task 9); the matrix carries no per-app setting.
//
// Base combinations for a brand B and appearance A: (source direction, default, source), (…, largest, source),
// (rtl, default, ar-XB), (rtl, largest, ar-XB), (ltr, default, en-XA). Nightly: every theme brand × appearance, the
// 5 base configs plus (dir(L), default|largest, L) for every real locale L other than the source. PR: the default
// brand's four non-en-XA base configs for each appearance in prAppearances ∩ appearances (the default appearance
// when that is empty), plus en-XA in the default appearance only.
import type { Config } from '../../../core/config.js';
import { kotlinString } from '../../../core/escape.js';
import type { ResolvedSet } from '../../../core/seams.js';
import type { RenderConfig, Tier } from '../../../core/types.js';
import type { AndroidOutputOptions } from '../options.js';
import { GENERATED_HEADER } from './render-theme.js';
import { themeAxes } from './model.js';

export interface MatrixConfig {
  key: string; // `${brand}.${appearance}.${direction}.${textSize}.${locale}`: the preview name and file stem
  config: RenderConfig;
  qualifier: string;
  fontScale: 1 | 2;
  night: boolean;
  tiers: Tier[];
  screenshotEngine: 'jvm' | 'emulator';
}
export interface RenderMatrix {
  version: 1;
  defaultBrand: string;
  brands: string[];
  appearances: string[];
  configs: MatrixConfig[];
}

/** Where pseudo-locale screenshots are taken: 'jvm' unless Task 19 decides otherwise. */
export const PSEUDO_LOCALE_ENGINE: 'jvm' | 'emulator' = 'jvm';
export const RTL_LANGUAGES: readonly string[] = Object.freeze(['ar', 'dv', 'fa', 'he', 'iw', 'ku', 'ps', 'sd', 'ug', 'ur', 'yi']);

const PSEUDO_RTL = 'ar-XB';
const PSEUDO_LONG = 'en-XA';
const PSEUDO = new Set([PSEUDO_RTL, PSEUDO_LONG]);

/** A BCP 47 tag as an Android resource qualifier: 'fr' → 'fr', 'fr-CA' → 'fr-rCA', 'zh-Hant-TW' → 'b+zh+Hant+TW'. */
export function androidQualifier(bcp47: string): string {
  const parts = bcp47.split('-');
  if (!parts.every((p) => /^[A-Za-z0-9]{1,8}$/.test(p)) || !/^[A-Za-z]{2,3}$/.test(parts[0]!)) {
    throw new Error(`${JSON.stringify(bcp47)} is not a BCP 47 language tag`);
  }
  if (parts.length === 1) return parts[0]!;
  if (parts.length === 2 && /^(?:[A-Za-z]{2}|\d{3})$/.test(parts[1]!)) return `${parts[0]}-r${parts[1]}`;
  return `b+${parts.join('+')}`;
}

const directionOf = (locale: string): 'ltr' | 'rtl' => (RTL_LANGUAGES.includes(locale.split('-')[0]!.toLowerCase()) ? 'rtl' : 'ltr');

export function buildRenderMatrix(set: ResolvedSet, config: Config, options: AndroidOutputOptions): RenderMatrix {
  const { brands, appearances, defaultBrand } = themeAxes(set, options);
  const source = config.sourceLocale;
  const others = config.locales.filter((l) => l.toLowerCase() !== source.toLowerCase());
  const defaultAppearance = set.defaultPermutation.appearance;
  const inPr = appearances.filter((a) => options.prAppearances.includes(a));
  const prAppearances = inPr.length > 0 ? inPr : [defaultAppearance];

  const configs: MatrixConfig[] = [];
  for (const brand of brands) {
    for (const appearance of appearances) {
      const base: [RenderConfig['direction'], RenderConfig['textSize'], string][] = [
        [directionOf(source), 'default', source],
        [directionOf(source), 'largest', source],
        ['rtl', 'default', PSEUDO_RTL],
        ['rtl', 'largest', PSEUDO_RTL],
        ['ltr', 'default', PSEUDO_LONG],
      ];
      for (const locale of others) base.push([directionOf(locale), 'default', locale], [directionOf(locale), 'largest', locale]);
      for (const [direction, textSize, locale] of base) {
        const pr =
          brand === defaultBrand &&
          (locale === PSEUDO_LONG ? appearance === defaultAppearance :prAppearances.includes(appearance) && (locale === source || locale === PSEUDO_RTL));
        configs.push({
          key: `${brand}.${appearance}.${direction}.${textSize}.${locale}`,
          config: { brand, appearance, direction, textSize, locale },
          qualifier: androidQualifier(locale),
          fontScale: textSize === 'largest' ? 2 : 1,
          night: options.appearanceMode[appearance] === 'dark',
          tiers: pr ? ['pr', 'nightly'] : ['nightly'],
          screenshotEngine: PSEUDO.has(locale) ? PSEUDO_LOCALE_ENGINE : 'jvm',
        });
      }
    }
  }
  return { version: 1, defaultBrand, brands, appearances, configs };
}

/** `annotation class DsMatrix` with one @Preview per config the JVM renders. */
export function renderMatrixKt(matrix: RenderMatrix, packageName: string): string {
  const previews = matrix.configs
    .filter((c) => c.screenshotEngine === 'jvm')
    .map((c) => {
      const night = c.night ? 'Configuration.UI_MODE_NIGHT_YES' : 'Configuration.UI_MODE_NIGHT_NO';
      return (
        `@Preview(name = ${kotlinString(c.key)}, group = ${kotlinString(`${c.config.brand}/${c.config.appearance}`)}, ` +
        `locale = ${kotlinString(c.qualifier)}, fontScale = ${c.fontScale}f, uiMode = ${night} or Configuration.UI_MODE_TYPE_NORMAL)`
      );
    });
  return [
    GENERATED_HEADER,
    '',
    `package ${packageName}`,
    '',
    'import android.content.res.Configuration',
    'import androidx.compose.ui.tooling.preview.Preview',
    '',
    '// Android Studio applies no brand or high-contrast override: it shows those previews in the default theme. The kit',
    '// renders each through IzzyDsThemeBridge.',
    ...previews,
    'annotation class DsMatrix',
    '',
  ].join('\n');
}
