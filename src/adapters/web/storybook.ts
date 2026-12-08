// izzy-ds/web/storybook (Plan 4 Task 13): what a Storybook story's globals do to the page. Browser-safe: the Storybook
// preview bundles this module, so it imports only tokens/appearance.ts (no Node, no Style Dictionary).
//
// The four globals are the ones the rendered stage sets in a story's URL (gallery.ts `entryUrl`) and in Storybook's Vitest
// run (`initialGlobals`): izzyBrand, izzyTheme (an appearance), izzyDir and locale.
import { appearanceAttributes } from './tokens/appearance.js';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * Puts <html> in the brand, appearance, direction and language the globals name: `data-brand`, `data-theme` (and
 * `data-contrast="more"` for a high-contrast appearance, removed otherwise so a story after a high-contrast one is not
 * left in it), `dir` and `lang`. A global that is missing or not a string leaves its attribute alone; an appearance
 * outside the izzy-ds profile throws.
 */
export function applyIzzyDsGlobals(globals: Record<string, unknown>, doc: Document = document): void {
  const html = doc.documentElement;
  const brand = str(globals.izzyBrand);
  if (brand !== undefined) html.setAttribute('data-brand', brand);
  const theme = str(globals.izzyTheme);
  if (theme !== undefined) {
    const attributes = appearanceAttributes(theme);
    html.setAttribute('data-theme', attributes['data-theme']);
    if (attributes['data-contrast'] === undefined) html.removeAttribute('data-contrast');
    else html.setAttribute('data-contrast', attributes['data-contrast']);
  }
  const dir = str(globals.izzyDir);
  if (dir !== undefined) html.setAttribute('dir', dir);
  const lang = str(globals.locale);
  if (lang !== undefined) html.setAttribute('lang', lang);
}
