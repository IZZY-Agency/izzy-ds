import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  configKey, expectedCanvas, launchArguments, parseMinTarget, PSEUDO_LONG, PSEUDO_RTL, renderMatrix, snapshotRelativePath,
} from '../../../../src/adapters/ios/rendered/matrix.js';
import { renderedUnitId } from '../../../../src/check/units.js';
import type { Spec } from '../../../../src/core/seams.js';
import type { RenderConfig } from '../../../../src/core/types.js';

const FIXTURES = 'native/ios/IzzyDSTestKit/Tests/IzzyDSTestKitTests/Fixtures';
const RTL: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: PSEUDO_RTL };

describe('renderMatrix', () => {
  const base = { brand: 'izzy', appearances: ['light', 'dark'] as const, sourceLocale: 'en', locales: ['en', 'fr'] };

  it('pr: per base appearance, source ltr and pseudo-rtl at both sizes, plus one pseudo-long', () => {
    const m = renderMatrix({ ...base, appearances: [...base.appearances], tier: 'pr' });
    expect(m).toHaveLength(9);
    expect(m).toContainEqual(RTL);
    const long = m.filter((c) => c.locale === PSEUDO_LONG);
    expect(long).toEqual([{ brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: PSEUDO_LONG }]);
    expect(m.filter((c) => c.locale === PSEUDO_RTL).every((c) => c.direction === 'rtl')).toBe(true);
  });

  it('nightly adds the other real locales and each high-contrast appearance', () => {
    expect(renderMatrix({ ...base, appearances: ['light', 'dark'], tier: 'nightly' })).toHaveLength(13);
    const hc = renderMatrix({ ...base, appearances: ['light', 'dark', 'high-contrast'], tier: 'nightly' });
    expect(hc).toHaveLength(15);
    expect(hc.filter((c) => c.appearance === 'high-contrast')).toEqual([
      { brand: 'izzy', appearance: 'high-contrast', direction: 'ltr', textSize: 'default', locale: 'en' },
      { brand: 'izzy', appearance: 'high-contrast', direction: 'ltr', textSize: 'largest', locale: 'en' },
    ]);
  });

  it('pr leaves out high contrast; a dark-only meta gives 5; edit gives none', () => {
    expect(renderMatrix({ ...base, appearances: ['light', 'dark', 'high-contrast'], tier: 'pr' })).toHaveLength(9);
    const dark = renderMatrix({ ...base, appearances: ['dark'], tier: 'pr' });
    expect(dark).toHaveLength(5);
    expect(dark.find((c) => c.locale === PSEUDO_LONG)?.appearance).toBe('dark');
    expect(renderMatrix({ ...base, appearances: ['light'], tier: 'edit' })).toEqual([]);
  });

  it('de-duplicates appearances: every configuration key once (D17)', () => {
    for (const tier of ['pr', 'nightly'] as const) {
      const m = renderMatrix({ ...base, appearances: ['light', 'light', 'dark', 'high-contrast', 'high-contrast'], tier });
      expect(new Set(m.map(configKey)).size).toBe(m.length);
      expect(m).toEqual(renderMatrix({ ...base, appearances: ['light', 'dark', 'high-contrast'], tier }));
    }
  });

  it('refuses a configured locale that spells a pseudo-locale (D17)', () => {
    for (const l of [PSEUDO_LONG, PSEUDO_RTL, 'Pseudo-Long']) {
      expect(() => renderMatrix({ ...base, appearances: [...base.appearances], locales: ['en', l], tier: 'nightly' })).toThrow(/pseudo-locale/);
      expect(() => renderMatrix({ ...base, appearances: [...base.appearances], sourceLocale: l, locales: [l], tier: 'pr' })).toThrow(/pseudo-locale/);
    }
  });

  it('is deterministic', () => {
    const a = renderMatrix({ ...base, appearances: ['light', 'dark'], tier: 'nightly' });
    expect(renderMatrix({ ...base, appearances: ['light', 'dark'], tier: 'nightly' })).toEqual(a);
  });

  it('refuses a locale that is not a language tag (it reaches -AppleLanguages)', () => {
    expect(() => renderMatrix({ ...base, appearances: ['light'], sourceLocale: 'en) (fr', tier: 'pr' })).toThrow(/locale/);
  });
});

describe('launch arguments and the canvas receipt', () => {
  it('gives the plan’s arguments, one value per entry', () => {
    expect(launchArguments('Button', 'disabled', RTL, 'en')).toEqual([
      '-izzy-ds-gallery', 'Button/disabled', '-izzy-ds-style', 'dark', '-izzy-ds-contrast', 'normal', '-izzy-ds-text-size', 'largest',
      '-izzy-ds-direction', 'rtl', '-NSShowNonLocalizedStrings', 'YES', '-AppleLanguages', '(en)', '-AppleLocale', 'en',
      '-NSForceRightToLeftWritingDirection', 'YES', '-AppleTextDirection', 'YES',
    ]);
  });

  it('pseudo-long doubles strings in the source language; a real locale names itself; high contrast is light/high', () => {
    const long = launchArguments('Card', 'default', { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: PSEUDO_LONG }, 'en');
    expect(long.slice(-2)).toEqual(['-NSDoubleLocalizedStrings', 'YES']);
    expect(long).toContain('(en)');
    const fr = launchArguments('Card', 'default', { brand: 'izzy', appearance: 'high-contrast', direction: 'ltr', textSize: 'default', locale: 'fr' }, 'en');
    expect(fr).toEqual([
      '-izzy-ds-gallery', 'Card/default', '-izzy-ds-style', 'light', '-izzy-ds-contrast', 'high', '-izzy-ds-text-size', 'default',
      '-izzy-ds-direction', 'ltr', '-NSShowNonLocalizedStrings', 'YES', '-AppleLanguages', '(fr)', '-AppleLocale', 'fr',
    ]);
  });

  it('expectedCanvas names the state and what the environment must see', () => {
    expect(expectedCanvas('Button', 'disabled', RTL)).toBe('izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=ok');
    expect(expectedCanvas('Card', 'default', { ...RTL, appearance: 'dark-high-contrast', textSize: 'default', direction: 'ltr' }))
      .toBe('izzy-ds.canvas|state=Card/default|scheme=dark|contrast=increased|size=large|dir=ltr|fonts=ok');
  });

  it('refuses an appearance the gallery cannot apply', () => {
    expect(() => launchArguments('Button', 'default', { ...RTL, appearance: 'sepia' }, 'en')).toThrow(/sepia/);
  });

  it('configKey is the part of the unit id after @', () => {
    expect(configKey(RTL)).toBe('izzy,dark,rtl,largest,pseudo-rtl');
    expect(renderedUnitId('ios', 'Button', 'disabled', RTL)).toBe(`ios:rendered:Button/disabled@${configKey(RTL)}`);
  });
});

describe('snapshotRelativePath (Task 7’s shared rule)', () => {
  const fixture = JSON.parse(readFileSync(`${FIXTURES}/snapshot-paths.json`, 'utf8')) as {
    examples: { component: string; state: string; configKey: string; path: string }[];
    sameFile: { component: string; state: string; configKey: string }[];
  };
  it.each(fixture.examples)('$component / $state', (e) => {
    expect(snapshotRelativePath(e.component, e.state, e.configKey)).toBe(e.path);
  });
  it('the sameFile pair is one path ignoring case', () => {
    const [a, b] = fixture.sameFile.map((e) => snapshotRelativePath(e.component, e.state, e.configKey));
    expect(a).not.toBe(b);
    expect(a!.toLowerCase()).toBe(b!.toLowerCase());
  });
});

describe('parseMinTarget', () => {
  const spec = (minTarget?: Partial<Record<'web' | 'ios' | 'android', string>>) => ({ a11y: minTarget === undefined ? undefined : { minTarget } }) as unknown as Spec;
  it('reads <n>pt, floors at 44, defaults to 44', () => {
    expect(parseMinTarget(spec({ ios: '48pt' }))).toBe(48);
    expect(parseMinTarget(spec({ ios: '40pt' }))).toBe(44);
    expect(parseMinTarget(spec({ ios: '44.5pt' }))).toBe(44.5);
    expect(parseMinTarget(spec())).toBe(44);
    expect(parseMinTarget(spec({ web: '24px' }))).toBe(44);
  });
  it('refuses another unit and a value the runner refuses (over 200 pt)', () => {
    expect(() => parseMinTarget(spec({ ios: '48dp' }))).toThrow(/pt/);
    expect(() => parseMinTarget(spec({ ios: '201pt' }))).toThrow(/200/);
  });
});
