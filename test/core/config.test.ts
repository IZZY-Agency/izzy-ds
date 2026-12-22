// URLs, paths, hashes and file contents in this suite are test inputs, not real data.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH, ConfigError, loadConfig, parseConfig, policiesOf } from '../../src/core/config.js';
import { tempDir } from '../helpers/temp.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { cliAt } from '../lifecycle/helpers/printed.js';
const VERSION = kitVersion(); // the kit's own version, named by the missing-config message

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

  it.each([
    // no host
    'https://', 'https:///home.git', 'https://:443/home.git', 'https://?x', 'https://#x',
    // raw newlines and other control characters
    'https://example.com/home.git\n', 'https://example.com/\nhome.git', '../home\r', 'home\u0000', 'home\u001b[0m', 'home\u007f',
    // credentials: config files are committed
    'https://user:secret@example.com/home.git', 'https://token@example.com/home.git', 'https://@example.com/home.git',
    // backslashes and UNC paths
    '..\\home', '\\\\server\\share\\home', 'home\\x', '//server/share/home', 'https://example.com\\@evil.example/home.git',
  ])('rejects home.url %j', (url) => {
    expect(fieldOf(() => parseConfig(consumer({ url })))).toBe('home.url');
  });

  it.each(['izzy-ds-home@1.2.0', 'main', 'release/1.x', 'v1.2.3'])('accepts home.ref %s', (ref) => {
    expect(parseConfig(consumer({ ref })).home!.ref).toBe(ref);
  });

  it.each(['-x', '.x', 'a b', 'a;b'])('rejects home.ref %s', (ref) => {
    expect(fieldOf(() => parseConfig(consumer({ ref })))).toBe('home.ref');
  });

  // Each of these is refused by `git check-ref-format --allow-onelevel`.
  it.each([
    'a..b', 'a//b', 'a/', '/a', 'x.lock', 'x.', '@', 'a@{b', 'a\u0001b', 'a\tb',
    'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a/.b', 'a.lock/b', 'release/x.lock',
  ])('rejects home.ref %j, which git refuses', (ref) => {
    expect(fieldOf(() => parseConfig(consumer({ ref })))).toBe('home.ref');
  });

  it('requires sourceLocale to be in locales', () => {
    expect(fieldOf(() => parseConfig(cfg({ sourceLocale: 'de' })))).toBe('locales');
    expect(() => parseConfig(cfg({ sourceLocale: 'de' }))).toThrow(/^locales: must include sourceLocale$/);
  });

  it('names both spellings when locales has sourceLocale in another case', () => {
    // Two spellings of one tag are refused: the message says which two, not that the locale is missing.
    const parse = () => parseConfig(cfg({ sourceLocale: 'en-US', locales: ['en-us', 'fr'] }));
    expect(fieldOf(parse)).toBe('locales');
    expect(parse).toThrow(/^locales: must spell sourceLocale the same way: sourceLocale is en-US, locales has en-us$/);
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
    // '..' anywhere, as braces and extglobs can make a '..' segment out of it
    for (const g of ['../x/**', '/abs/**', 'a\\b', '{..,src}/x/**', '@(..)/x', 'src/{a,..}/**', 'a..b/**']) {
      expect(fieldOf(() => parseConfig(make(g))), g).toBe(`${field}.0`);
    }
    expect(() => parseConfig(make('src/**/*.css'))).not.toThrow();
    expect(() => parseConfig(make('src/**/*.{ts,tsx}'))).not.toThrow();
  });

  it.each(cases)('rejects a glob whose alternative or character class can leave the repo in %s', (field, make) => {
    // an alternative that starts with '/' or a drive prefix, straight after '{', ',', '(' or '|'
    for (const g of ['{/etc,src}/**', 'src/{a,/etc}/**', '+(/tmp|src)/x', '@(src|/tmp)/x', '{C:/x,src}/**', 'src/{a,c:x}/**'])
      expect(fieldOf(() => parseConfig(make(g))), g).toBe(`${field}.0`);
    // a character class that can match '.' in a segment that can match '..'
    for (const g of ['[.][.]/*', '.[.]/*', '[.]./*', 'src/[.][.]/x', '[.]{.,x}/*'])
      expect(fieldOf(() => parseConfig(make(g))), g).toBe(`${field}.0`);
    // a '.' that starts a segment (at the start or right after '/') followed by '{' or '('
    for (const g of ['.{.,x}/*', 'src/.(.|x)/*', 'src/.{a,b}/x', '.(x)/*'])
      expect(fieldOf(() => parseConfig(make(g))), g).toBe(`${field}.0`);
    // a '.' segment, which matches nothing in the repo walk (S10), and an empty brace alternative followed by '/'
    // (S11: `{,x}/etc` can name `/etc`)
    for (const g of ['./src/**', 'src/./x/*', '.', 'src/.', '{,x}/etc/**', 'src/{a,}/x', '{,}/**',
      'src//components/**', 'src/', 'a//b/*.ts']) // and an empty segment (A8): it matches nothing either
      expect(fieldOf(() => parseConfig(make(g))), g).toBe(`${field}.0`);
    // the same characters where they can't leave the repo
    for (const g of ['src/{a,b}/**', '+(src|lib)/**/*.ts', 'src/[ab]*/x.ts', 'src/[.]x/*', '.[a-z]*/*', 'src/**/*.{css,scss,less}',
      'src/**/*.{ts,tsx}', '*.{css,scss}', 'src/a.(b)', '.storybook/*.{ts,tsx}', 'src/*.{,m}js', '.env'])
      expect(() => parseConfig(make(g)), g).not.toThrow();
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
    expect(parseConfig(cfg({ packageDir: '.' })).packageDir).toBe('.');
  });

  it('rejects a packageDir that isRepoPath refuses: control characters, backslashes, empty or dot segments', () => {
    for (const p of ['foo\n\\..\\..\\outside', 'a\u0001b', 'a\u007f', 'a\\b', '', 'a/', 'a//b', './a', 'a/./b', 'C:x']) {
      expect(fieldOf(() => parseConfig(cfg({ packageDir: p }))), JSON.stringify(p)).toBe('packageDir');
    }
  });

  it('rejects an empty or blank reason on a gap or a level change', () => {
    const lc = (reason: string) => cfg({ levelChanges: [{ scope: 'core', from: 'observe', to: 'strict', reason, date: '2026-10-27' }] });
    for (const reason of ['', ' ', '\t\n']) {
      expect(fieldOf(() => parseConfig(cfg({ core: { level: 'strict', gaps: [{ unit: 'core:x', reason }] } }))), JSON.stringify(reason)).toBe('core.gaps.0.reason');
      expect(fieldOf(() => parseConfig(web({ gaps: [{ unit: 'web:rendered', reason }] }))), JSON.stringify(reason)).toBe('platforms.web.gaps.0.reason');
      expect(fieldOf(() => parseConfig(lc(reason))), JSON.stringify(reason)).toBe('levelChanges.0.reason');
    }
    expect(parseConfig(lc('moving to strict after the cleanup')).levelChanges[0]!.reason).toBe('moving to strict after the cleanup');
  });

  // W1 Next.js run (L4): gaps at strict were accepted and then ignored. observe keeps them: they are recorded there
  // before the move to baseline (Plan 3, observe → baseline readiness).
  it('refuses gaps at level strict, for core and for a platform; baseline and observe keep them', () => {
    const gaps = [{ unit: 'web:rendered:setup', reason: 'no gallery yet' }];
    const message = (json: string) => {
      try {
        parseConfig(json);
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        return (err as ConfigError).message;
      }
      throw new Error('expected parseConfig to throw');
    };
    expect(message(cfg({ core: { level: 'strict', gaps: [{ unit: 'core:contrast', reason: 'r' }] } }))).toBe(
      'core.gaps: gaps are allowed at levels observe and baseline, not at strict (design §7.1)',
    );
    expect(message(web({ level: 'strict', gaps }))).toBe('platforms.web.gaps: gaps are allowed at levels observe and baseline, not at strict (design §7.1)');
    expect(parseConfig(web({ gaps })).platforms.web!.gaps).toEqual(gaps);
    expect(parseConfig(web({ level: 'observe', gaps })).platforms.web!.gaps).toEqual(gaps);
    expect(parseConfig(web({ level: 'strict', gaps: [] })).platforms.web!.gaps).toEqual([]);
  });

  it('rejects a duplicate locale or output, naming the entry and the value', () => {
    const err = (json: string) => {
      try {
        parseConfig(json);
      } catch (e) {
        return e as ConfigError;
      }
      throw new Error('expected parseConfig to throw');
    };
    const loc = err(cfg({ locales: ['en', 'fr', 'en'] }));
    expect(loc).toBeInstanceOf(ConfigError);
    expect(loc.field).toBe('locales.2');
    expect(loc.message).toContain('"en"');
    // BCP 47 tags are case-insensitive: 'en-us' repeats 'en-US'
    const caseOnly = err(cfg({ locales: ['en', 'en-US', 'en-us'] }));
    expect(caseOnly.field).toBe('locales.2');
    expect(caseOnly.message).toContain('"en-us"');
    expect(err(cfg({ locales: ['en', 'EN'] })).field).toBe('locales.1');
    const out = err(cfg({ platforms: { web: { level: 'baseline' } }, outputs: ['web', 'web'] }));
    expect(out.field).toBe('outputs.1');
    expect(out.message).toContain('"web"');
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
    root = tempDir('izzy-ds-config-');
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

  it('points a missing file at izzy-ds init', async () => {
    const err = await loadConfig(root).catch((e: unknown) => e);
    expect((err as ConfigError).message).toBe(
      `.izzy-ds/config.json not found; set the project up with ${cliAt(root)} init`,
    );
  });
});
