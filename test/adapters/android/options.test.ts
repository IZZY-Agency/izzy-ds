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
      spGroups: ['font', 'letter-spacing'],
    });
    expect(androidOptionsSchema.parse({})).toEqual({
      gradleRoot: '.', module: ':app', variant: 'debug', composeRules: false, composeLints: false, a11yFailOn: 'warning', gradleCache: 'basic',
      timeouts: { detektSeconds: 120, gradleMinutes: 45 },
    });
  });

  it('an explicit spGroups is kept as written', () => {
    expect(androidOutputOptionsSchema.parse({ spGroups: ['font'] }).spGroups).toEqual(['font']);
    expect(androidOutputOptionsSchema.parse({ spGroups: [] }).spGroups).toEqual([]);
  });

  it('names the field of each error', () => {
    const full = Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.text.default']));
    delete full.surfaceDim;
    const out = (o: unknown) => () => androidOutputOptionsFrom(config({ output: o }));
    expect(fieldOf(out({ colorScheme: full }))).toBe('outputOptions.android.colorScheme'); // the map: it lists every missing role (A22)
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

  it('gradleCache is basic or enhanced; any other value is refused with the two named', () => {
    const cache = (gradleCache: unknown) => androidOptionsFrom(config({ options: { gradleCache } })).gradleCache;
    expect(cache('basic')).toBe('basic');
    expect(cache('enhanced')).toBe('enhanced');
    // `external` is a value of the action's own that turns its cache off: not one of the option's
    for (const other of ['external', 'Basic', '', true, null]) {
      expect(fieldOf(() => cache(other)), String(other)).toBe('platforms.android.options.gradleCache');
      expect(() => cache(other), String(other)).toThrow(/"basic".*"enhanced"/);
    }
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

  it('a partial colorScheme says an explicit map must name every role, and which are missing (A22)', () => {
    const partial = Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.text.default']));
    delete partial.surfaceDim;
    delete partial.primary;
    expect(() => androidOutputOptionsFrom(config({ output: { colorScheme: partial } }))).toThrow(
      /an explicit map must name every role \(or use "auto"\); missing: primary, surfaceDim|missing: surfaceDim, primary/,
    );
    expect(() => androidOutputOptionsFrom(config({ output: { colorScheme: 'some' } }))).toThrow(/must be "auto" or a map that names every role/);
  });

  it('gradleRoot is stored canonical: a harmless spelling is refused with the form to write (A22)', () => {
    const opt = (gradleRoot: string) => () => androidOptionsFrom(config({ options: { gradleRoot } }));
    expect(opt('./android')).toThrow(/write "android": stored paths are canonical/);
    expect(opt('android/')).toThrow(/write "android": stored paths are canonical/);
    expect(opt('./')).toThrow(/write "\.": stored paths are canonical/);
    expect(opt('../android')).toThrow(/must be "\." or a canonical repo-relative POSIX directory such as "android"/);
    expect(androidOptionsFrom(config({ options: { gradleRoot: 'android' } })).gradleRoot).toBe('android');
  });
});
