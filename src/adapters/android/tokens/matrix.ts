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
import { GENERATED_HEADER, MATRIX_NAME_SUPPRESSION } from './render-theme.js';
import { themeAxes } from './model.js';

/** The tiers that render, the smaller first: every configuration is of `nightly`, and a part of them of `pr` too. `edit`
 * renders nothing. The CI workflow offers these to a run started by hand (workflow.ts). */
export const RENDER_TIERS = ['pr', 'nightly'] as const satisfies readonly Tier[];

export interface MatrixConfig {
  key: string; // `${brand}.${appearance}.${direction}.${textSize}.${locale}`: the preview name and file stem
  config: RenderConfig;
  qualifier: string;
  note?: string; // what the rendering leaves out of the locale; absent when nothing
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
/**
 * Languages whose likely script (ICU, which Android takes layout direction from) is one of RTL_SCRIPTS. Generated once,
 * not at build time, by maximising every code aa..zz and aaa..zzz: `new Intl.Locale(code).maximize().script`, with
 * Node v22.23.4, ICU 78.3, CLDR 48.0. A test sweeps the same codes against the running ICU when its version is
 * RTL_LANGUAGES_ICU (other versions disagree on a few rare codes) and names any code where the two disagree, so the
 * list is updated on purpose, together with that constant. 285 codes, sorted. Legacy codes follow ICU: iw and ji are
 * Hebrew script (rtl), in is Latin.
 */
export const RTL_LANGUAGES: readonly string[] = Object.freeze([
  'aao', 'abh', 'abv', 'acm', 'acq', 'acw', 'acx', 'adf', 'ae', 'aeb', 'aec', 'aee', 'aeq', 'afb', 'aib', 'aii', 'aij',
  'aiq', 'ajp', 'ajt', 'aju', 'amw', 'apc', 'apd', 'ar', 'ara', 'arb', 'arc', 'arq', 'ars', 'ary', 'arz', 'ask', 'atn',
  'auj', 'auz', 'avd', 'ave', 'avl', 'ayh', 'ayl', 'ayn', 'ayp', 'azb', 'bal', 'bcc', 'bdz', 'bej', 'bft', 'bgn', 'bgp',
  'bhe', 'bhm', 'bhn', 'bjf', 'bjm', 'bqi', 'brh', 'brk', 'bsh', 'bsk', 'chg', 'cja', 'ckb', 'cld', 'clh', 'czk', 'dcc',
  'def', 'deh', 'dgl', 'div', 'dmk', 'dml', 'drw', 'dv', 'ecy', 'esh', 'fa', 'fas', 'fay', 'faz', 'fia', 'fub', 'gbz',
  'ggg', 'gha', 'ghr', 'gig', 'gjk', 'gju', 'glh', 'glk', 'grr', 'gwc', 'gwf', 'gwt', 'gzi', 'hac', 'haz', 'hbo', 'he',
  'heb', 'hkh', 'hnd', 'hno', 'hoh', 'hrt', 'hrz', 'hss', 'huy', 'isk', 'itk', 'iw', 'jad', 'jat', 'jbe', 'jbn', 'jdg',
  'ji', 'jnd', 'jog', 'jpa', 'jpr', 'jrb', 'jye', 'kas', 'kbu', 'kby', 'kcy', 'kfm', 'khw', 'klj', 'kmz', 'kqd', 'ks',
  'ktl', 'kvx', 'kxp', 'kzh', 'lad', 'lah', 'lhs', 'lki', 'lrc', 'lrk', 'lrl', 'lsa', 'lsd', 'lss', 'luv', 'luz', 'mby',
  'mde', 'mey', 'mfa', 'mfi', 'mhj', 'mid', 'mki', 'mnj', 'mve', 'mvy', 'myz', 'mzb', 'mzn', 'nli', 'nlm', 'nqo', 'ntz',
  'nyq', 'oar', 'obm', 'odk', 'oru', 'ota', 'otk', 'oui', 'pal', 'pbt', 'pbu', 'per', 'pes', 'pgd', 'phl', 'phn', 'phr',
  'phv', 'plk', 'pmu', 'pnb', 'prc', 'prd', 'prs', 'prx', 'ps', 'psh', 'psi', 'pst', 'pus', 'qxq', 'rdb', 'rhg', 'rmt',
  'sam', 'sbn', 'scl', 'sd', 'sdb', 'sdf', 'sdg', 'sdh', 'sds', 'sgl', 'sgr', 'sgy', 'shd', 'shm', 'shu', 'shv', 'siy',
  'siz', 'skr', 'smp', 'smy', 'snd', 'sog', 'sqo', 'sqt', 'srh', 'srz', 'ssh', 'sts', 'swb', 'syc', 'syn', 'syr', 'tjo',
  'tks', 'tmr', 'tnf', 'tov', 'tra', 'trg', 'trm', 'trw', 'ug', 'uig', 'ur', 'urd', 'ush', 'uzs', 'vaf', 'vgr', 'vmh',
  'wbk', 'wlo', 'wne', 'wni', 'wsv', 'xco', 'xhe', 'xka', 'xkc', 'xkj', 'xkp', 'xld', 'xly', 'xmn', 'xmr', 'xna', 'xpr',
  'xsa', 'xvi', 'ydd', 'ydg', 'yhd', 'yi', 'yid', 'yih', 'yud', 'zba', 'zdj', 'zrp', 'zum',
]);
/** `process.versions.icu` of the Node that generated RTL_LANGUAGES. */
export const RTL_LANGUAGES_ICU = '78.3';

const PSEUDO_RTL = 'ar-XB';
const PSEUDO_LONG = 'en-XA';
const PSEUDO = new Set([PSEUDO_RTL, PSEUDO_LONG]);

/**
 * Scripts written right to left, as ICU (which Android takes layout direction from) reports them; a test checks
 * the list against Intl.Locale's text info.
 */
export const RTL_SCRIPTS: readonly string[] = Object.freeze([
  'Adlm', 'Arab', 'Armi', 'Avst', 'Chrs', 'Cprt', 'Elym', 'Hatr', 'Hebr', 'Hung', 'Khar', 'Lydi', 'Mand', 'Mani', 'Mend', 'Merc',
  'Mero', 'Narb', 'Nbat', 'Nkoo', 'Orkh', 'Ougr', 'Palm', 'Phli', 'Phlp', 'Phnx', 'Prti', 'Rohg', 'Samr', 'Sarb', 'Sogd', 'Sogo',
  'Syrc', 'Thaa', 'Yezi',
]);

function subtags(bcp47: string): string[] {
  const parts = bcp47.split('-');
  if (!parts.every((p) => /^[A-Za-z0-9]{1,8}$/.test(p)) || !/^[A-Za-z]{2,3}$/.test(parts[0]!)) {
    throw new Error(`${JSON.stringify(bcp47)} is not a BCP 47 language tag`);
  }
  return parts;
}

const SCRIPT = /^[A-Za-z]{4}$/;
const REGION = /^(?:[A-Za-z]{2}|\d{3})$/;

/**
 * The canonical spelling: language lowercase, script title case, region uppercase, the rest lowercase ('EN-xa' →
 * 'en-XA'). A script or a region is one only in its BCP 47 position, right after the language: the subtags of an
 * extension or of private use ('ar-EG-u-nu-latn') are neither. Only the case changes: Intl.Locale would also replace
 * subtags from CLDR's alias data ('sh' → 'sr-Latn'), so it is not used here.
 */
export function canonicalLocale(bcp47: string): string {
  const [language, ...rest] = subtags(bcp47).map((p) => p.toLowerCase());
  let i = 0;
  if (SCRIPT.test(rest[i] ?? '')) {
    rest[i] = rest[i]![0]!.toUpperCase() + rest[i]!.slice(1);
    i += 1;
  }
  if (REGION.test(rest[i] ?? '')) rest[i] = rest[i]!.toUpperCase();
  return [language, ...rest].join('-');
}

const VARIANT = /^(?:[A-Za-z0-9]{5,8}|\d[A-Za-z0-9]{3})$/;

/**
 * The canonical tag split into what an Android qualifier can hold (a language, script, region and one variant) and the
 * rest. aapt2 reads at most those four (AOSP libs/androidfw/Locale.cpp, InitFromBcp47TagImpl): an extension, private
 * use or a second variant would fail the parse or be read as one of them.
 */
function qualifierSubtags(bcp47: string): { held: string[]; rest: string[] } {
  const parts = canonicalLocale(bcp47).split('-');
  let n = 1;
  for (const position of [SCRIPT, REGION, VARIANT]) if (position.test(parts[n] ?? '')) n += 1;
  return { held: parts.slice(0, n), rest: parts.slice(n) };
}

/**
 * A BCP 47 tag as an Android resource qualifier. The legacy form (`fr`, `fr-rCA`) takes a tag that is a two-letter
 * language and an optional two-letter region only; everything else (a three-letter language, a numeric region, a
 * script, a variant, an extension) is `b+` (developer.android.com, "Providing resources"): 'es-419' → 'b+es+419',
 * 'zh-Hant-TW' → 'b+zh+Hant+TW', 'ar-EG-u-nu-latn' → 'b+ar+EG'.
 */
export function androidQualifier(bcp47: string): string {
  const { held, rest } = qualifierSubtags(bcp47);
  const [language, region] = held;
  const legacy = rest.length === 0 && /^[a-z]{2}$/.test(language!) && (held.length === 1 || (held.length === 2 && /^[A-Z]{2}$/.test(region!)));
  if (!legacy) return `b+${held.join('+')}`;
  return held.length === 1 ? language! : `${language}-r${region}`;
}

function renderingNote(bcp47: string): string | undefined {
  const { rest } = qualifierSubtags(bcp47);
  return rest.length === 0 ? undefined : `the rendering does not apply -${rest.join('-')}: an Android qualifier holds a language, script, region and one variant`;
}

/** Layout direction: from the script when the tag names one ('az-Arab' rtl, 'uz-Latn' ltr), else from the language. */
export function directionOf(locale: string): 'ltr' | 'rtl' {
  const parts = canonicalLocale(locale).split('-');
  const script = SCRIPT.test(parts[1] ?? '') ? parts[1] : undefined;
  if (script !== undefined) return RTL_SCRIPTS.includes(script) ? 'rtl' : 'ltr';
  return RTL_LANGUAGES.includes(parts[0]!) ? 'rtl' : 'ltr';
}

export function buildRenderMatrix(set: ResolvedSet, config: Config, options: AndroidOutputOptions): RenderMatrix {
  const { brands, appearances, defaultBrand } = themeAxes(set, options);
  // Locale ids compare without regard to case; pseudo-locales come only from the base rows.
  const source = canonicalLocale(config.sourceLocale);
  const others = [...new Set(config.locales.map(canonicalLocale))].filter((l) => l !== source && !PSEUDO.has(l));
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
        const note = renderingNote(locale);
        configs.push({
          key: `${brand}.${appearance}.${direction}.${textSize}.${locale}`,
          config: { brand, appearance, direction, textSize, locale },
          qualifier: androidQualifier(locale),
          ...(note === undefined ? {} : { note }),
          fontScale: textSize === 'largest' ? 2 : 1,
          night: options.appearanceMode[appearance] === 'dark',
          tiers: pr ? [...RENDER_TIERS] : ['nightly'],
          screenshotEngine: PSEUDO.has(locale) ? PSEUDO_LOCALE_ENGINE : 'jvm',
        });
      }
    }
  }
  return { version: 1, defaultBrand, brands, appearances, configs };
}

/**
 * `annotation class DsMatrix` with one @Preview per config the JVM renders. `system` and `defaultAppearance` are the
 * model's (`systemAppearances`): what DsTheme shows in Android Studio, which applies no override (the default brand).
 * A group naming another brand or appearance says what Studio shows: `izzy/high-contrast (Studio: izzy/light)`,
 * `beta/dark (Studio: izzy/dark)` (issue #105). Nothing reads the group; `name` is the matrix key the rendered stage reads.
 */
export function renderMatrixKt(
  matrix: RenderMatrix,
  packageName: string,
  system: { light: string | null; dark: string | null },
  defaultAppearance: string,
): string {
  const followsSystem = system.light !== null && system.dark !== null;
  const studioShows = (night: boolean) => (followsSystem ? (night ? system.dark : system.light)! : defaultAppearance);
  const previews = matrix.configs
    .filter((c) => c.screenshotEngine === 'jvm')
    .map((c) => {
      const night = c.night ? 'Configuration.UI_MODE_NIGHT_YES' : 'Configuration.UI_MODE_NIGHT_NO';
      const shown = studioShows(c.night);
      const same = c.config.brand === matrix.defaultBrand && shown === c.config.appearance;
      const group = `${c.config.brand}/${c.config.appearance}${same ? '' : ` (Studio: ${matrix.defaultBrand}/${shown})`}`;
      return (
        (c.note === undefined ? '' : `// ${c.key.replace(/[\r\n]/g, ' ')}: ${c.note}\n`) +
        `@Preview(name = ${kotlinString(c.key)}, group = ${kotlinString(group)}, ` +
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
    ...MATRIX_NAME_SUPPRESSION,
    'annotation class DsMatrix',
    '',
  ].join('\n');
}
