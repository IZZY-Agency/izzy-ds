import { describe, expect, it } from 'vitest';
import {
  androidDistDir, androidOptionsFrom, androidOptionsSchema, androidOutputOptionsFrom, androidOutputOptionsSchema,
} from '../../../src/adapters/android/options.js';
import { M3_COLOR_ROLES } from '../../../src/adapters/android/m3-roles.js';
import { ConfigError, type Config } from '../../../src/core/config.js';

// Test input: a minimal config shape; only the fields the options readers touch.
const config = (over: { options?: unknown; output?: unknown; role?: Config['role'] }): Config =>
  ({
    role: over.role ?? 'home',
    platforms: over.options === undefined ? {} : { android: { options: over.options } },
    outputOptions: over.output === undefined ? {} : { android: over.output },
  }) as unknown as Config;

const fieldOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).field;
  }
  throw new Error('did not throw');
};

describe('android options', () => {
  it('minimal options get every default', () => {
    expect(androidOutputOptionsSchema.parse({})).toEqual({
      packageName: 'agency.izzy.ds.tokens',
      colorScheme: 'auto', typography: 'auto', shapes: 'auto',
      prAppearances: ['light', 'dark'],
      appearanceMode: { light: 'light', dark: 'dark', 'high-contrast': 'light', 'dark-high-contrast': 'dark' },
      spGroups: ['font'],
    });
    expect(androidOptionsSchema.parse({})).toEqual({
      gradleRoot: '.', module: ':app', variant: 'debug', composeRules: false, composeLints: false, a11yFailOn: 'warning',
      timeouts: { detektSeconds: 120, gradleMinutes: 45 },
    });
  });

  it('names the field of each error', () => {
    const full = Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.text.default']));
    delete full.surfaceDim;
    const out = (o: unknown) => () => androidOutputOptionsFrom(config({ output: o }));
    expect(fieldOf(out({ colorScheme: full }))).toBe('outputOptions.android.colorScheme.surfaceDim');
    expect(fieldOf(out({ rClass: 'x' }))).toBe('outputOptions.android.rClass');
    expect(fieldOf(out({ fonts: {} }))).toBe('outputOptions.android.fonts');
    expect(fieldOf(out({ packageName: 'agency.object' }))).toBe('outputOptions.android.packageName');
    expect(fieldOf(out({ brands: [] }))).toBe('outputOptions.android.brands');
    expect(fieldOf(out({ outputDir: 'x' }))).toBe('outputOptions.android.outputDir');
    const opt = (o: unknown) => () => androidOptionsFrom(config({ options: o }));
    expect(fieldOf(opt({ brands: [] }))).toBe('platforms.android.options.brands');
    expect(fieldOf(opt({ outputDir: 'x' }))).toBe('platforms.android.options.outputDir');
    expect(fieldOf(opt({ colorScheme: 'auto' }))).toBe('platforms.android.options.colorScheme');
    expect(fieldOf(opt({ timeouts: { detektSeconds: 0 } }))).toBe('platforms.android.options.timeouts.detektSeconds');
  });

  it('accepts a complete explicit map and valid package names', () => {
    const full = Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.text.default']));
    const parsed = androidOutputOptionsFrom(config({ output: { colorScheme: full, packageName: 'com.acme.ds_tokens', brands: ['a', 'b'] } }));
    expect(parsed.colorScheme).toEqual(full);
    expect(parsed.packageName).toBe('com.acme.ds_tokens');
    expect(androidOptionsFrom(config({})).module).toBe(':app');
  });

  it('androidDistDir follows the role', () => {
    expect(androidDistDir({ role: 'home' })).toBe('tokens-dist/android');
    expect(androidDistDir({ role: 'both' })).toBe('tokens-dist/android');
    expect(androidDistDir({ role: 'consumer' })).toBe('.izzy-ds/home/tokens-dist/android');
  });
});
