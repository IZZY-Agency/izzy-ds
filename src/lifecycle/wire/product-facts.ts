// The product-facts block in PRODUCT.md (spec §4.1; Plan 3 Task 12): the settings impeccable's skill reads, generated
// from .izzy-ds/config.json. It is Task 2's REGENERATED_KIT_BLOCKS entry { path: 'PRODUCT.md', marker: 'izzy-ds-product' },
// so every planner that writes it passes productFactsBlock(config) in its draft's kitBlocks (round 8, R7-8).
import type { Config } from '../../core/config.js';

export const PRODUCT_FACTS_MARKER = 'izzy-ds-product';
export const PRODUCT_PATH = 'PRODUCT.md';

type TextInfo = { direction?: unknown };
type LocaleWithTextInfo = Intl.Locale & { getTextInfo?: () => TextInfo; textInfo?: TextInfo };

/**
 * The writing direction of a BCP 47 tag: `Intl.Locale.prototype.getTextInfo()` where it exists, else the `textInfo`
 * getter (Node 22 has only the getter). 'ltr' when neither says 'rtl'.
 */
export function localeDirection(tag: string): 'ltr' | 'rtl' {
  const locale = new Intl.Locale(tag) as LocaleWithTextInfo;
  const info = typeof locale.getTextInfo === 'function' ? locale.getTextInfo() : locale.textInfo;
  return info?.direction === 'rtl' ? 'rtl' : 'ltr';
}

/** The block's text (no trailing newline; upsertBlock adds one). */
export function productFactsBlock(config: Config): string {
  const rtl = config.locales.filter((l) => localeDirection(l) === 'rtl');
  return [
    'izzy-ds settings, generated from `.izzy-ds/config.json` (change them there):',
    '',
    `- Accessibility: WCAG 2.2 ${config.a11yLevel}`,
    `- Locales: ${config.locales.join(', ')} (source: ${config.sourceLocale})`,
    `- Right-to-left locales: ${rtl.length > 0 ? rtl.join(', ') : 'none'}`,
  ].join('\n');
}

export function productFactsStep(config: Config): { kind: 'managed-block'; path: string; marker: string; block: string } {
  return { kind: 'managed-block', path: PRODUCT_PATH, marker: PRODUCT_FACTS_MARKER, block: productFactsBlock(config) };
}
