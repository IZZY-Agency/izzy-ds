import { describe, expect, it } from 'vitest';
import type { Config } from '../../../src/core/config.js';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderMatrix, viewportFor } from '../../../src/adapters/web/rendered/matrix.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';

// Test inputs: the brand, appearance and locale names are made up for the matrix's arithmetic.
const themes = (brands: string[], appearances: string[]): ThemesManifest => ({
  v: 1,
  prefix: 'fx',
  brands,
  appearances,
  default: { brand: brands[0]!, appearance: appearances[0]! },
  projection: { brand: brands[0]!, appearance: appearances[0]! },
  tailwind: {},
});
const cfg = (locales: string[]): Config => ({ sourceLocale: locales[0]!, locales }) as Config;
const key = (c: RenderConfig) => [c.brand, c.appearance, c.direction, c.textSize, c.locale].join(',');
const rc = (brand: string, appearance: string, direction: 'ltr' | 'rtl', textSize: 'default' | 'largest', locale: string): RenderConfig => ({
  brand, appearance, direction, textSize, locale,
});

describe('renderMatrix', () => {
  it('edit renders nothing', () => {
    expect(renderMatrix(themes(['izzy'], ['dark']), cfg(['en']), 'en-XA', 'edit')).toEqual([]);
  });

  it('pr: 9 configs in the listed order', () => {
    const got = renderMatrix(themes(['izzy'], ['dark', 'light']), cfg(['en', 'fr']), 'en-XA', 'pr');
    expect(got).toEqual([
      rc('izzy', 'dark', 'ltr', 'default', 'en'),
      rc('izzy', 'dark', 'ltr', 'largest', 'en'),
      rc('izzy', 'dark', 'rtl', 'default', 'en-XA'),
      rc('izzy', 'dark', 'rtl', 'largest', 'en-XA'),
      rc('izzy', 'light', 'ltr', 'default', 'en'),
      rc('izzy', 'light', 'ltr', 'largest', 'en'),
      rc('izzy', 'light', 'rtl', 'default', 'en-XA'),
      rc('izzy', 'light', 'rtl', 'largest', 'en-XA'),
      rc('izzy', 'dark', 'ltr', 'default', 'en-XA'), // pseudo-long
    ]);
    expect(got[0]).toEqual({ brand: 'izzy', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' });
  });

  it('pr uses the default brand only, and its default appearance for pseudo-long', () => {
    const t = themes(['izzy', 'other'], ['light', 'dark']);
    t.default = { brand: 'other', appearance: 'dark' };
    const got = renderMatrix(t, cfg(['en']), 'en-XA', 'pr');
    expect(new Set(got.map((c) => c.brand))).toEqual(new Set(['other']));
    expect(got.at(-1)).toEqual(rc('other', 'dark', 'ltr', 'default', 'en-XA'));
  });

  it('pr excludes high-contrast and dark-high-contrast', () => {
    const got = renderMatrix(themes(['izzy'], ['dark', 'light', 'high-contrast', 'dark-high-contrast']), cfg(['en']), 'en-XA', 'pr');
    expect(got.map((c) => c.appearance)).not.toContain('high-contrast');
    expect(got.map((c) => c.appearance)).not.toContain('dark-high-contrast');
    expect(got).toHaveLength(9);
  });

  it('nightly: 2 brands x 3 appearances x 3 x 2 + 2 pseudo-long, all distinct', () => {
    const got = renderMatrix(themes(['a', 'b'], ['dark', 'light', 'high-contrast']), cfg(['en', 'fr']), 'en-XA', 'nightly');
    expect(got).toHaveLength(38);
    expect(new Set(got.map(key)).size).toBe(38);
    expect(got.filter((c) => c.appearance === 'high-contrast')).toHaveLength(12);
    expect(got.filter((c) => c.direction === 'ltr' && c.locale === 'en-XA')).toEqual([
      rc('a', 'dark', 'ltr', 'default', 'en-XA'),
      rc('b', 'dark', 'ltr', 'default', 'en-XA'),
    ]);
  });

  it('a pseudo locale listed among the real ones is not rendered twice', () => {
    const got = renderMatrix(themes(['a'], ['dark']), cfg(['en', 'en-XA']), 'en-XA', 'nightly');
    expect(new Set(got.map(key)).size).toBe(got.length);
  });
});

describe('viewportFor', () => {
  it('default is 1280x800 at 1x; largest is a 200% zoom: 640x400 at 2x', () => {
    expect(viewportFor(rc('a', 'dark', 'ltr', 'default', 'en'))).toEqual({ width: 1280, height: 800, deviceScaleFactor: 1 });
    expect(viewportFor(rc('a', 'dark', 'ltr', 'largest', 'en'))).toEqual({ width: 640, height: 400, deviceScaleFactor: 2 });
  });
});
