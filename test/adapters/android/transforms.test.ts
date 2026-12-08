// Plan 6 Task 2: the Compose value transforms and Kotlin name helpers.
import { describe, expect, it } from 'vitest';
import type { PlatformConfig as SdPlatformConfig, TransformedToken } from 'style-dictionary/types';
import { EscapeError } from '../../../src/core/escape.js';
import type { ResolvedToken } from '../../../src/core/seams.js';
import { KOTLIN_HARD_KEYWORDS, kotlinName, kotlinRef } from '../../../src/adapters/android/kotlin-names.js';
import {
  ANDROID_TRANSFORMS,
  TokenValueError,
  androidHooks,
  dimensionPx,
  durationMs,
  formatKotlinNumber,
  withResolvedValues,
} from '../../../src/adapters/android/tokens/transforms.js';
import { isUiToken, runStyleDictionary } from '../../../src/tokens/style-dictionary.js';

// test input: token names and values below exist only to exercise the transforms.
const t = (name: string, type: ResolvedToken['type'], value: unknown, tier: ResolvedToken['tier'] = 'semantic', aliasOf?: string): ResolvedToken => ({
  name,
  type,
  tier,
  value,
  ...(aliasOf === undefined ? {} : { aliasOf }),
});

/** Runs the Android transforms over `tokens` and returns { kotlinName: literal } for every UI token. */
async function literals(tokens: ResolvedToken[], spGroups = ['font']): Promise<Record<string, string>> {
  const hooks = androidHooks({ prefix: 'ds', spGroups, basePx: 16 });
  hooks.formats = {
    ...hooks.formats,
    'test/literals': ({ dictionary }) =>
      JSON.stringify(Object.fromEntries(dictionary.allTokens.map((x: TransformedToken) => [x.name, x.$value]))),
  };
  const platform: SdPlatformConfig = {
    transforms: [...ANDROID_TRANSFORMS],
    buildPath: 'out/',
    files: [{ destination: 'literals.json', format: 'test/literals', filter: isUiToken }],
  };
  const files = await runStyleDictionary(withResolvedValues(new Map(tokens.map((x) => [x.name, x]))), platform, hooks);
  return JSON.parse(String(files[0]!.contents)) as Record<string, string>;
}

describe('value helpers', () => {
  it('dp honours units', () => {
    expect(dimensionPx('space.inline.md', { value: 16, unit: 'px' }, 16)).toBe(16);
    expect(dimensionPx('space.x', { value: 1.5, unit: 'rem' }, 16)).toBe(24);
    expect(dimensionPx('space.x', '16px', 16)).toBe(16);
    expect(dimensionPx('space.x', '0.5rem', 16)).toBe(8);
    expect(() => dimensionPx('space.x', { value: 1, unit: 'em' }, 16)).toThrow(/space\.x.*em/);
    expect(() => dimensionPx('space.x', { value: Number.NaN, unit: 'px' }, 16)).toThrow(TokenValueError);
    expect(() => dimensionPx('space.x', '16', 16)).toThrow(TokenValueError);
  });

  it('formats Kotlin numbers', () => {
    expect(formatKotlinNumber(16)).toBe('16');
    expect(formatKotlinNumber(0.5)).toBe('0.5');
    expect(formatKotlinNumber(1e-7)).toBe('0.0000001');
    expect(formatKotlinNumber(1.25e-8)).toBe('0.0000000125');
    expect(formatKotlinNumber(1e21)).toBe('1000000000000000000000');
    expect(formatKotlinNumber(-0)).toBe('0');
    expect(formatKotlinNumber(-2.5)).toBe('-2.5');
    expect(() => formatKotlinNumber(Number.NaN)).toThrow();
    expect(() => formatKotlinNumber(Number.POSITIVE_INFINITY)).toThrow();
  });

  it('durations are integral milliseconds', () => {
    expect(durationMs('motion.fast', { value: 0.2, unit: 's' })).toBe(200);
    expect(durationMs('motion.x', { value: 0.035, unit: 's' })).toBe(35); // 0.035 * 1000 is 35.00000000000001 in binary
    expect(durationMs('motion.x', { value: 150, unit: 'ms' })).toBe(150);
    expect(() => durationMs('motion.x', { value: 0.15, unit: 'ms' })).toThrow(/motion\.x/);
    expect(() => durationMs('motion.x', { value: 0.0005, unit: 's' })).toThrow(TokenValueError);
    expect(() => durationMs('motion.x', { value: 1, unit: 'min' })).toThrow(/motion\.x/);
  });

  it('every error names its token', () => {
    const err = (() => {
      try {
        dimensionPx('space.bad', { value: 1, unit: 'vh' }, 16);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(TokenValueError);
    expect((err as TokenValueError).token).toBe('space.bad');
  });
});

describe('Kotlin names', () => {
  it('backticks hard keywords only, through kotlinIdentifier', () => {
    expect(kotlinName('is')).toBe('`is`');
    expect(kotlinName('textDefault')).toBe('textDefault');
    expect(() => kotlinName('2xl')).toThrow(EscapeError);
    expect(kotlinRef('DsColor.is')).toBe('DsColor.`is`');
    expect(kotlinRef('DsSpace.space2xl')).toBe('DsSpace.space2xl');
    expect(KOTLIN_HARD_KEYWORDS).toHaveLength(28);
    for (const k of KOTLIN_HARD_KEYWORDS) expect(kotlinName(k)).toBe(`\`${k}\``);
  });
});

describe('androidHooks through runStyleDictionary', () => {
  it('lists the transforms in order', () => {
    expect(ANDROID_TRANSFORMS).toEqual([
      'izzy-ds/android/name',
      'izzy-ds/android/dp',
      'izzy-ds/android/sp',
      'izzy-ds/android/ms',
      'izzy-ds/android/easing',
      'izzy-ds/android/font-weight',
      'izzy-ds/android/float',
      'izzy-ds/android/typography',
      'color/composeColor',
    ]);
  });

  it('writes Compose literals in Compose units', async () => {
    const out = await literals([
      t('space.inline.md', 'dimension', { value: 16, unit: 'px' }),
      t('space.half', 'dimension', { value: 0.5, unit: 'px' }),
      t('space.neg', 'dimension', { value: -4, unit: 'px' }),
      t('font.size.body', 'dimension', { value: 1, unit: 'rem' }),
      t('motion.easing.standard', 'cubicBezier', [0.2, 0, 0, 1]),
      t('motion.duration.fast', 'duration', { value: 0.2, unit: 's' }),
      t('font.weight.strong', 'fontWeight', 'bold'),
      t('font.weight.semi', 'fontWeight', 'semi-bold'),
      t('font.weight.num', 'fontWeight', 450),
      t('opacity.muted', 'number', 0.6),
      t('opacity.full', 'number', 1),
      t('color.text.default', 'color', { colorSpace: 'srgb', components: [221 / 255, 218 / 255, 207 / 255] }),
      t('color.scrim', 'color', { colorSpace: 'srgb', components: [10 / 255, 11 / 255, 16 / 255], alpha: 128 / 255 }),
      t('color.is', 'color', { colorSpace: 'srgb', components: [0, 0, 0] }),
      t('space.2xl', 'dimension', { value: 24, unit: 'px' }),
      t('color.amber.400', 'color', { colorSpace: 'srgb', components: [1, 0, 0] }, 'primitive'),
    ]);
    expect(out).toEqual({
      inlineMd: '16.dp',
      half: '0.5.dp',
      neg: '-4.dp',
      sizeBody: '16.sp',
      easingStandard: 'CubicBezierEasing(0.2f, 0f, 0f, 1f)',
      durationFast: '200',
      weightStrong: 'FontWeight(700)',
      weightSemi: 'FontWeight(600)',
      weightNum: 'FontWeight(450)',
      muted: '0.6f',
      full: '1f',
      textDefault: 'Color(0xffdddacf)', // Style Dictionary 5.7.1's composeColor writes lowercase hex, AARRGGBB
      scrim: 'Color(0x800a0b10)',
      '`is`': 'Color(0xff000000)',
      space2xl: '24.dp',
    });
  });

  it('sp follows spGroups', async () => {
    const out = await literals([t('text.size.body', 'dimension', { value: 14, unit: 'px' }), t('font.size.x', 'dimension', { value: 14, unit: 'px' })], ['text']);
    expect(out).toEqual({ sizeBody: '14.sp', sizeX: '14.dp' });
  });

  it('a value Compose cannot hold fails the run, naming the token', async () => {
    await expect(literals([t('space.huge', 'dimension', { value: 1e39, unit: 'px' })])).rejects.toThrow(/space\.huge/);
    await expect(literals([t('font.weight.bad', 'fontWeight', 0)])).rejects.toThrow(/font\.weight\.bad/);
    await expect(literals([t('font.weight.frac', 'fontWeight', 450.5)])).rejects.toThrow(/font\.weight\.frac/);
    await expect(literals([t('motion.easing.bad', 'cubicBezier', [1.2, 0, 0, 1])])).rejects.toThrow(/motion\.easing\.bad/);
    await expect(literals([t('motion.duration.long', 'duration', { value: 3e9, unit: 'ms' })])).rejects.toThrow(/motion\.duration\.long/);
  });

  it('an alias takes its own transform on the resolved value, whatever the target', async () => {
    const out = await literals([
      t('size.4', 'dimension', { value: 16, unit: 'px' }, 'primitive'),
      t('space.inline.md', 'dimension', { value: 16, unit: 'px' }, 'semantic', 'size.4'),
      t('font.size.body', 'dimension', { value: 16, unit: 'px' }, 'semantic', 'space.inline.md'),
    ]);
    expect(out).toEqual({ inlineMd: '16.dp', sizeBody: '16.sp' });
  });

  it('an integer dimension outside Int range is written as a Double', async () => {
    expect(await literals([t('space.big', 'dimension', { value: 3e9, unit: 'px' })])).toEqual({ big: '3000000000.0.dp' });
  });
});
