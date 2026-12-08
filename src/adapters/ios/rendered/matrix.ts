// What the iOS rendered stage renders (Plan 5 Task 8): the configurations per tier (spec §7.1), and per unit the launch
// arguments, the canvas receipt and the snapshot file the kit's runner (native/ios/IzzyDSTestKit) expects.
import { renderedUnitId } from '../../../check/units.js';
import type { Spec } from '../../../core/seams.js';
import type { RenderConfig, Tier } from '../../../core/types.js';
import type { IosAppearance } from '../tokens/fold.js';

export const PSEUDO_LONG = 'pseudo-long';
export const PSEUDO_RTL = 'pseudo-rtl';

/** The smallest and largest target the runner accepts (Task 7's validatePlan: 44...200 pt). */
export const MIN_TARGET_FLOOR = 44;
export const MIN_TARGET_CEILING = 200;

// A locale reaches `-AppleLanguages (<lang>)` (a property-list array) and `-AppleLocale`: a plain language tag only.
const LOCALE = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*$/;
const HIGH_CONTRAST = new Set<string>(['high-contrast', 'dark-high-contrast']);

// appearance → the gallery's style and contrast arguments (Task 7)
const TRAITS: Readonly<Record<IosAppearance, { style: 'light' | 'dark'; contrast: 'normal' | 'high' }>> = {
  light: { style: 'light', contrast: 'normal' },
  dark: { style: 'dark', contrast: 'normal' },
  'high-contrast': { style: 'light', contrast: 'high' },
  'dark-high-contrast': { style: 'dark', contrast: 'high' },
};

function traitsOf(appearance: string): { style: 'light' | 'dark'; contrast: 'normal' | 'high' } {
  if (!Object.hasOwn(TRAITS, appearance)) throw new Error(`appearance ${JSON.stringify(appearance)} is not one the iOS gallery can apply (${Object.keys(TRAITS).join(', ')})`);
  return TRAITS[appearance as IosAppearance];
}

function checkLocale(locale: string): string {
  if ([PSEUDO_LONG, PSEUDO_RTL].includes(locale.toLowerCase())) throw new Error(`locale ${JSON.stringify(locale)} spells one of izzy-ds's pseudo-locales (${PSEUDO_LONG}, ${PSEUDO_RTL}), which the rendered check adds itself: name a real language`);
  if (!LOCALE.test(locale)) throw new Error(`locale ${JSON.stringify(locale)} is not a language tag the simulator can be launched in`);
  return locale;
}

/**
 * The configurations, in a fixed order. base = the meta's appearances without high contrast.
 * pr: per base appearance, (ltr, sourceLocale) and (rtl, pseudo-rtl), each at default and largest; then one pseudo-long.
 * nightly: pr, then each other real locale × base × ltr × both sizes, then each high-contrast appearance × (ltr, source).
 */
export function renderMatrix(i: { tier: Tier; brand: string; appearances: IosAppearance[]; sourceLocale: string; locales: string[] }): RenderConfig[] {
  if (i.tier === 'edit') return [];
  checkLocale(i.sourceLocale);
  for (const l of i.locales) checkLocale(l);
  const appearances = [...new Set(i.appearances)]; // a repeated appearance would plan its units twice (review D17)
  const base = appearances.filter((a) => !HIGH_CONTRAST.has(a));
  const out: RenderConfig[] = [];
  const sizes = ['default', 'largest'] as const;
  const add = (appearance: string, direction: 'ltr' | 'rtl', locale: string) => {
    for (const textSize of sizes) out.push({ brand: i.brand, appearance, direction, textSize, locale });
  };
  for (const a of base) {
    add(a, 'ltr', i.sourceLocale);
    add(a, 'rtl', PSEUDO_RTL);
  }
  if (base.length > 0) out.push({ brand: i.brand, appearance: base[0]!, direction: 'ltr', textSize: 'default', locale: PSEUDO_LONG });
  if (i.tier === 'nightly') {
    for (const locale of [...new Set(i.locales)].filter((l) => l !== i.sourceLocale)) {
      for (const a of base) add(a, 'ltr', locale);
    }
    for (const a of appearances.filter((x) => HIGH_CONTRAST.has(x))) add(a, 'ltr', i.sourceLocale);
  }
  return out;
}

/** The part of renderedUnitId after '@'. */
export function configKey(c: RenderConfig): string {
  const id = renderedUnitId('ios', 'X', 'x', c);
  return id.slice(id.indexOf('@') + 1);
}

/** The app's launch arguments for one unit: one value per entry (spec §7.3, Task 7). */
export function launchArguments(component: string, state: string, c: RenderConfig, sourceLocale: string): string[] {
  const { style, contrast } = traitsOf(c.appearance);
  const pseudo = c.locale === PSEUDO_LONG || c.locale === PSEUDO_RTL;
  const lang = checkLocale(pseudo ? sourceLocale : c.locale);
  const args = [
    '-izzy-ds-gallery', `${component}/${state}`, '-izzy-ds-style', style, '-izzy-ds-contrast', contrast, '-izzy-ds-text-size', c.textSize,
    '-izzy-ds-direction', c.direction, '-NSShowNonLocalizedStrings', 'YES', '-AppleLanguages', `(${lang})`, '-AppleLocale', lang,
  ];
  if (c.locale === PSEUDO_LONG) args.push('-NSDoubleLocalizedStrings', 'YES');
  if (c.locale === PSEUDO_RTL) args.push('-NSForceRightToLeftWritingDirection', 'YES', '-AppleTextDirection', 'YES');
  return args;
}

/** The canvas identifier the gallery must report for this unit (Task 7's receipt). */
export function expectedCanvas(component: string, state: string, c: RenderConfig): string {
  const { style, contrast } = traitsOf(c.appearance);
  return [
    'izzy-ds.canvas', `state=${component}/${state}`, `scheme=${style}`, `contrast=${contrast === 'high' ? 'increased' : 'standard'}`,
    `size=${c.textSize === 'largest' ? 'accessibility5' : 'large'}`, `dir=${c.direction}`, 'fonts=ok',
  ].join('|');
}

// Task 7's enc: every UTF-8 byte outside A-Z a-z 0-9 _ , - as % and two upper-case hex digits.
function enc(s: string): string {
  let out = '';
  for (const b of new TextEncoder().encode(s)) {
    const ch = String.fromCharCode(b);
    out += /[A-Za-z0-9_,-]/.test(ch) ? ch : `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/** The reference image's path under the snapshot directory (Fixtures/snapshot-paths.json). */
export function snapshotRelativePath(component: string, state: string, key: string): string {
  return `${enc(component)}/${enc(state)}.${enc(key)}.png`;
}

/** `a11y.minTarget.ios` ('<n>pt'): absent → 44; floored at 44; another unit or more than 200 pt throws. */
export function parseMinTarget(spec: Spec): number {
  const raw = spec.a11y?.minTarget?.ios;
  if (raw === undefined) return MIN_TARGET_FLOOR;
  const m = /^(\d+(?:\.\d+)?)pt$/.exec(raw);
  if (m === null) throw new Error(`spec ${spec.name}: a11y.min-target.ios is ${JSON.stringify(raw)}; iOS targets are given in pt, e.g. 44pt`);
  const n = Number(m[1]);
  if (n > MIN_TARGET_CEILING) throw new Error(`spec ${spec.name}: a11y.min-target.ios is ${raw}, over the ${MIN_TARGET_CEILING} pt the runner accepts`);
  return Math.max(n, MIN_TARGET_FLOOR);
}
