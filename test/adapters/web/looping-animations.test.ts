import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/core/config.js';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderMatrix } from '../../../src/adapters/web/rendered/matrix.js';
import { loopingAnimationConfig } from '../../../src/adapters/web/rendered/looping-animations.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';

// test input: test/fixtures/web-static (default fx/dark, projection fx/light, locales ['en'], pseudo en-XA)
const fixture = path.join(import.meta.dirname, '../../fixtures/web-static');
const themesOf = (): ThemesManifest => JSON.parse(readFileSync(path.join(fixture, 'tokens-dist/css/themes.json'), 'utf8')) as ThemesManifest;
const at = (appearance: string): RenderConfig => ({ brand: 'fx', appearance, direction: 'ltr', textSize: 'default', locale: 'en' });

describe('loopingAnimationConfig', () => {
  it("picks the theme's default permutation, ltr, default text size, the source locale (the fixture's pr matrix)", async () => {
    const config = await loadConfig(fixture);
    const themes = themesOf();
    const configs = renderMatrix(themes, config, 'en-XA', 'pr');
    expect(configs.length).toBeGreaterThan(1);
    expect(loopingAnimationConfig(configs, themes, 'en')).toEqual(at('dark'));
  });

  it('picks the default permutation where it is not the first configuration', async () => {
    const config = await loadConfig(fixture);
    // test input: the fixture's theme with its appearances listed light first
    const themes: ThemesManifest = { ...themesOf(), appearances: ['light', 'dark'] };
    const configs = renderMatrix(themes, config, 'en-XA', 'pr');
    expect(configs[0]).toEqual(at('light'));
    expect(loopingAnimationConfig(configs, themes, 'en')).toEqual(at('dark'));
  });

  it("runs on a theme whose only appearance is dark (the default's appearance, not 'light' by name)", async () => {
    const config = await loadConfig(fixture);
    // test input: a theme with only a dark appearance
    const themes: ThemesManifest = {
      v: 1, prefix: 'fx', brands: ['fx'], appearances: ['dark'], default: { brand: 'fx', appearance: 'dark' },
      projection: { brand: 'fx', appearance: 'dark' }, tailwind: {},
    };
    const configs = renderMatrix(themes, config, 'en-XA', 'pr');
    expect(loopingAnimationConfig(configs, themes, 'en')).toEqual(at('dark'));
  });

  it("gets the matrix's first configuration when the default appearance is one the pr matrix leaves out", async () => {
    const config = await loadConfig(fixture);
    // test input: high-contrast is the default appearance, and pr renders no high-contrast appearance
    const themes: ThemesManifest = {
      v: 1, prefix: 'fx', brands: ['fx'], appearances: ['high-contrast', 'light'], default: { brand: 'fx', appearance: 'high-contrast' },
      projection: { brand: 'fx', appearance: 'light' }, tailwind: {},
    };
    const configs = renderMatrix(themes, config, 'en-XA', 'pr');
    // only the pseudo-long rendering (en-XA) has the default appearance: none at the source locale
    expect(configs.filter((c) => c.appearance === 'high-contrast').map((c) => c.locale)).toEqual(['en-XA']);
    expect(configs[0]).toEqual(at('light'));
    expect(loopingAnimationConfig(configs, themes, 'en')).toEqual(configs[0]);
  });

  it('an empty matrix gives undefined', () => {
    expect(loopingAnimationConfig([], themesOf(), 'en')).toBeUndefined();
  });
});
