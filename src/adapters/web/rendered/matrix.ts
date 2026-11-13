import type { Config } from '../../../core/config.js';
import type { RenderConfig, Tier } from '../../../core/types.js';
import type { ThemesManifest } from '../tokens/output.js';

// The appearances the pr tier leaves to the nightly run (spec §7.1).
const NIGHTLY_ONLY = new Set(['high-contrast', 'dark-high-contrast']);
const TEXT_SIZES = ['default', 'largest'] as const;

const keyOf = (c: RenderConfig) => [c.brand, c.appearance, c.direction, c.textSize, c.locale].join('\0');

/**
 * The renderings one tier takes (spec §7.1). edit: none. pr: the default brand's appearances (not the high-contrast
 * ones), ltr in the source locale and rtl in the pseudo-locale, at both text sizes, plus one pseudo-long. nightly:
 * every brand and appearance, ltr in every real locale and rtl in the pseudo-locale, at both text sizes, plus one
 * pseudo-long per brand. Order: brand, appearance, direction, text size, locale; no duplicates.
 */
export function renderMatrix(themes: ThemesManifest, config: Config, pseudoLocale: string, tier: Tier): RenderConfig[] {
  if (tier === 'edit') return [];
  const nightly = tier === 'nightly';
  const brands = nightly ? themes.brands : [themes.default.brand];
  const appearances = nightly ? themes.appearances : themes.appearances.filter((a) => !NIGHTLY_ONLY.has(a));
  const real = (nightly ? config.locales : [config.sourceLocale]).filter((l) => l !== pseudoLocale);
  const out: RenderConfig[] = [];
  const seen = new Set<string>();
  const add = (c: RenderConfig) => {
    const k = keyOf(c);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(c);
  };
  for (const brand of brands) {
    for (const appearance of appearances) {
      for (const direction of ['ltr', 'rtl'] as const) {
        for (const textSize of TEXT_SIZES) {
          for (const locale of direction === 'ltr' ? real : [pseudoLocale]) add({ brand, appearance, direction, textSize, locale });
        }
      }
    }
    // pseudo-long: the pseudo-locale's longer text in the default look, left to right
    add({ brand, appearance: themes.default.appearance, direction: 'ltr', textSize: 'default', locale: pseudoLocale });
  }
  return out;
}

/**
 * The viewport of one rendering. `largest` is a 200% page zoom (WCAG 1.4.4): it halves the CSS viewport and doubles
 * the device scale factor.
 */
export function viewportFor(c: RenderConfig): { width: number; height: number; deviceScaleFactor: number } {
  return c.textSize === 'largest' ? { width: 640, height: 400, deviceScaleFactor: 2 } : { width: 1280, height: 800, deviceScaleFactor: 1 };
}
