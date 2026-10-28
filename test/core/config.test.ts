// URLs, paths, hashes and file contents in this suite are test inputs, not real data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH, ConfigError, loadConfig, parseConfig, policiesOf } from '../../src/core/config.js';

const MIN = {
  version: 1,
  role: 'both',
  prefix: 'izzy',
  sourceLocale: 'en',
  locales: ['en', 'fr'],
  a11yLevel: 'AA',
  core: { level: 'strict' },
};
const MIN_PARSED = {
  version: 1,
  role: 'both',
  prefix: 'izzy',
  sourceLocale: 'en',
  locales: ['en', 'fr'],
  a11yLevel: 'AA',
  core: { level: 'strict', gaps: [] },
  platforms: {},
  outputs: [],
  outputOptions: {},
  packageDir: '.',
  globalStyles: [],
  levelChanges: [],
};
const HOME = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
const WEB = { platforms: { web: { level: 'baseline' } }, outputs: ['web'] };

const cfg = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...MIN, ...extra });
const web = (patch: Record<string, unknown>) => cfg({ platforms: { web: { level: 'baseline', ...patch } }, outputs: ['web'] });
const consumer = (home: Record<string, unknown>) => cfg({ role: 'consumer', home: { ...HOME, ...home } });

function fieldOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).name).toBe('ConfigError');
    return (err as ConfigError).field;
  }
  throw new Error('expected parseConfig to throw');
}

describe('parseConfig', () => {
  it('parses a minimal valid home config', () => {
    const c = parseConfig(cfg());
    expect(c).toEqual(MIN_PARSED);
    expect('home' in c).toBe(false);
  });

  it('fills platform defaults', () => {
    const c = parseConfig(cfg(WEB));
    expect(c.platforms.web).toEqual({
      level: 'baseline', gaps: [], source: [], generated: [], components: [], galleries: [], translations: [],
    });
    expect('options' in c.platforms.web!).toBe(false);
  });

  it('keeps platform options as given', () => {
    const c = parseConfig(web({ options: { x: 1 } }));
    expect(c.platforms.web!.options).toEqual({ x: 1 });
  });

  it("rejects malformed JSON and a non-object root with field '(root)'", () => {
    expect(fieldOf(() => parseConfig('{nope'))).toBe('(root)');
    expect(fieldOf(() => parseConfig('[]'))).toBe('(root)');
  });

  it('rejects an unknown top-level key, naming it', () => {
    expect(fieldOf(() => parseConfig(cfg({ lvl: 1 })))).toBe('lvl');
  });

  it('rejects an unknown nested key, naming its full path', () => {
    expect(fieldOf(() => parseConfig(web({ lvl: 1 })))).toBe('platforms.web.lvl');
  });

  it('rejects a level outside observe|baseline|strict', () => {
    expect(fieldOf(() => parseConfig(web({ level: 'loose' })))).toBe('platforms.web.level');
  });

  it('requires home when role is consumer', () => {
    expect(fieldOf(() => parseConfig(cfg({ role: 'consumer' })))).toBe('home');
  });

  it('rejects home when role is home or both', () => {
    expect(fieldOf(() => parseConfig(cfg({ role: 'home', home: HOME })))).toBe('home');
    expect(fieldOf(() => parseConfig(cfg({ role: 'both', home: HOME })))).toBe('home');
  });

  it('accepts a consumer with a valid home and no outputs', () => {
    expect(parseConfig(consumer({})).home).toEqual(HOME);
  });

  it("rejects home.commit that isn't 40 hex and home.digest that isn't sha256:<64 hex>", () => {
    expect(fieldOf(() => parseConfig(consumer({ commit: 'abc' })))).toBe('home.commit');
    expect(fieldOf(() => parseConfig(consumer({ commit: 'g'.repeat(40) })))).toBe('home.commit');
    expect(fieldOf(() => parseConfig(consumer({ digest: 'b'.repeat(64) })))).toBe('home.digest');
    expect(fieldOf(() => parseConfig(consumer({ digest: `sha256:${'b'.repeat(63)}` })))).toBe('home.digest');
  });

  it.each(['https://example.com/home.git', '../home', '/srv/home', 'home', './x'])('accepts home.url %s', (url) => {
    expect(parseConfig(consumer({ url })).home!.url).toBe(url);
  });

  it.each([
    'http://example.com/home.git',
    'file:///srv/home',
    'ssh://git@example.com/home.git',
    'git@example.com:home.git',
    '-uhttps://example.com',
    '--upload-pack=x',
    'ext::sh -c id',
    'fd::3',
    'example.com:home.git',
    'C:/x',
    '',
  ])('rejects home.url %s', (url) => {
    expect(fieldOf(() => parseConfig(consumer({ url })))).toBe('home.url');
  });

  // An IPv6 literal host has '::' after the first '/'; 2001:db8::/32 is the IPv6 documentation range.
  it.each(['https://[::1]/repo.git', 'https://[2001:db8::1]:8443/home.git'])('accepts an https home.url with an IPv6 host: %s', (url) => {
    expect(parseConfig(consumer({ url })).home!.url).toBe(url);
  });

  // git transport-helper syntax '<transport>::<address>': '::' before any '/'
  it.each(['ext::sh -c touch% /tmp/x', 'fd::17', '::foo'])('rejects git transport-helper syntax in home.url: %s', (url) => {
    expect(fieldOf(() => parseConfig(consumer({ url })))).toBe('home.url');
  });

  it.each(['izzy-ds-home@1.2.0', 'main', 'release/1.x'])('accepts home.ref %s', (ref) => {
    expect(parseConfig(consumer({ ref })).home!.ref).toBe(ref);
  });

  it.each(['-x', '.x', 'a b', 'a;b'])('rejects home.ref %s', (ref) => {
    expect(fieldOf(() => parseConfig(consumer({ ref })))).toBe('home.ref');
  });

  it('requires sourceLocale to be in locales', () => {
    expect(fieldOf(() => parseConfig(cfg({ sourceLocale: 'de' })))).toBe('locales');
  });

  it('rejects locales that Intl.getCanonicalLocales rejects', () => {
    expect(fieldOf(() => parseConfig(cfg({ sourceLocale: 'en_US', locales: ['en_US'] })))).toBe('sourceLocale');
    expect(fieldOf(() => parseConfig(cfg({ locales: ['en', 'x y'] })))).toBe('locales.1');
  });

  const globFields = ['source', 'generated', 'components', 'galleries', 'translations'];
  const cases = [
    ...globFields.map((f) => [`platforms.web.${f}`, (g: string) => web({ [f]: [g] })] as const),
    ['globalStyles', (g: string) => cfg({ globalStyles: [g] })] as const,
  ];
  it.each(cases)('rejects a glob that escapes or is not POSIX in %s', (field, make) => {
    for (const g of ['../x/**', '/abs/**', 'a\\b']) {
      expect(fieldOf(() => parseConfig(make(g)))).toBe(`${field}.0`);
    }
    expect(() => parseConfig(make('src/**/*.css'))).not.toThrow();
  });

  it("accepts '<component>' in galleries and rejects it in components and translations", () => {
    expect(() => parseConfig(web({ galleries: ['gallery/<component>.html'] }))).not.toThrow();
    expect(fieldOf(() => parseConfig(web({ components: ['<component>/**'] })))).toBe('platforms.web.components.0');
    expect(fieldOf(() => parseConfig(web({ translations: ['<component>/*.json'] })))).toBe('platforms.web.translations.0');
  });

  it('requires outputs to include every platform in platforms when role is home or both', () => {
    expect(fieldOf(() => parseConfig(cfg({ platforms: { web: { level: 'baseline' } } })))).toBe('outputs');
    expect(fieldOf(() => parseConfig(cfg({ role: 'home', platforms: { web: { level: 'baseline' } }, outputs: ['ios'] })))).toBe('outputs');
  });

  it('requires outputs to be empty when role is consumer', () => {
    expect(fieldOf(() => parseConfig(JSON.stringify({ ...MIN, role: 'consumer', home: HOME, outputs: ['web'] })))).toBe('outputs');
  });

  it("rejects packageDir '../x' and '/abs'", () => {
    expect(fieldOf(() => parseConfig(cfg({ packageDir: '../x' })))).toBe('packageDir');
    expect(fieldOf(() => parseConfig(cfg({ packageDir: '/abs' })))).toBe('packageDir');
    expect(parseConfig(cfg({ packageDir: 'packages/ds' })).packageDir).toBe('packages/ds');
  });

  it("rejects prefix 'Izzy-1'", () => {
    expect(fieldOf(() => parseConfig(cfg({ prefix: 'Izzy-1' })))).toBe('prefix');
  });

  it('checks levelChanges dates', () => {
    const lc = (date: string) => cfg({ levelChanges: [{ scope: 'core', from: 'observe', to: 'strict', reason: 'r', date }] });
    expect(parseConfig(lc('2026-10-27')).levelChanges[0]!.date).toBe('2026-10-27');
    for (const d of ['2026-13-01', '2026-02-30', '27/10/2026']) {
      expect(fieldOf(() => parseConfig(lc(d)))).toBe('levelChanges.0.date');
    }
  });
});

describe('policiesOf', () => {
  it('maps core and each platform to {level, gaps}', () => {
    const gap = { unit: 'web:rendered', reason: 'r' };
    const c = parseConfig(cfg({ platforms: { web: { level: 'baseline', gaps: [gap] } }, outputs: ['web'] }));
    expect(policiesOf(c)).toEqual({
      core: { level: 'strict', gaps: [] },
      web: { level: 'baseline', gaps: [gap] },
    });
  });
});

describe('loadConfig', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'izzy-ds-config-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reads .izzy-ds/config.json from a temp root', async () => {
    fs.mkdirSync(path.join(root, '.izzy-ds'));
    fs.writeFileSync(path.join(root, CONFIG_PATH), cfg());
    expect(await loadConfig(root)).toEqual(MIN_PARSED);
  });

  it("maps a missing file to ConfigError with field '(file)'", async () => {
    const err = await loadConfig(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).name).toBe('ConfigError');
    expect((err as ConfigError).field).toBe('(file)');
  });
});
