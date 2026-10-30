// Inputs are test inputs (see test/fixtures/web-pseudo/README.md).
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pseudoCatalog, pseudoFiles } from '../../../src/adapters/web/pseudo/catalogs.js';
import { webPseudoGenerator } from '../../../src/adapters/web/pseudo/generator.js';
import { pseudoString } from '../../../src/adapters/web/pseudo/transform.js';
import { BuildError, runBuild } from '../../../src/build/run-build.js';
import { ConfigError, loadConfig, type Config } from '../../../src/core/config.js';

const FIXTURE = path.resolve('test/fixtures/web-pseudo');

describe('pseudoCatalog', () => {
  it('recurses objects and arrays, leaves non-strings, keeps order', () => {
    const out = pseudoCatalog({ b: 'Name', a: { c: ['Name', 3, true, null] } }, []) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['b', 'a']);
    expect(out).toEqual({ b: pseudoString('Name'), a: { c: [pseudoString('Name'), 3, true, null] } });
  });
  it('keeps a keep key verbatim at any depth', () => {
    const out = pseudoCatalog({ x: [{ slug: 'first-item', title: 'Name' }], slug: 'top' }, ['slug']);
    expect(out).toEqual({ x: [{ slug: 'first-item', title: pseudoString('Name') }], slug: 'top' });
  });
});

describe('pseudoFiles', () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'pseudo-'));
    await cp(FIXTURE, tmp, { recursive: true });
  });
  afterEach(() => rm(tmp, { recursive: true, force: true }));

  it('writes one en-XA file per catalog', async () => {
    const config = await loadConfig(tmp);
    const files = await pseudoFiles(tmp, config);
    expect(files.map((f) => f.path)).toEqual(['src/i18n/en-XA.json', 'src/content/items/en-XA.json']);
    const first = JSON.parse(files[0]!.contents as string);
    expect(first.form.name).toBe('⟦Ñåɱé Ñ⟧');
    expect(first.limits[0]).toBe(3);
    expect((files[0]!.contents as string).endsWith('}\n')).toBe(true);
    const second = JSON.parse(files[1]!.contents as string);
    expect(second.items[0].slug).toBe('first-item');
    expect(second.items[0].title).toBe('⟦Ñåɱé Ñ⟧');
  });

  it('includes packageDir in the paths', async () => {
    const config = { ...(await loadConfig(tmp)), packageDir: 'app' };
    await cp(path.join(tmp, 'src'), path.join(tmp, 'app/src'), { recursive: true });
    const files = await pseudoFiles(tmp, config);
    expect(files.map((f) => f.path)).toEqual(['app/src/i18n/en-XA.json', 'app/src/content/items/en-XA.json']);
  });

  it('is deterministic', async () => {
    const config = await loadConfig(tmp);
    expect(await pseudoFiles(tmp, config)).toEqual(await pseudoFiles(tmp, config));
  });

  it('is [] without web or without catalogs', async () => {
    const config = await loadConfig(tmp);
    expect(await pseudoFiles(tmp, { ...config, platforms: {} })).toEqual([]);
    expect(await pseudoFiles(tmp, { ...config, platforms: { web: { ...config.platforms.web!, options: {} } } })).toEqual([]);
  });

  describe('never overwrites a real catalog', () => {
    // Each case writes a test-input French catalog beside the fixture's, runs izzy-ds build with the pseudo-locale
    // generator, and checks the build refused before writing: every catalog keeps its bytes.
    const FR = '{ "form": { "name": "Nom" } }\n'; // test input
    const snapshot = async (files: string[]) => Promise.all(files.map((f) => readFile(path.join(tmp, f))));
    const withWeb = (config: Config, i18n: object): Config => ({
      ...config,
      platforms: { web: { ...config.platforms.web!, options: { i18n } } },
    });

    it.each([
      ['fr', 'a configured locale'],
      ['FR', 'a configured locale'],
      ['en', 'the source locale'],
      ['EN', 'the source locale'],
    ])('refuses pseudoLocale %s, %s, with a ConfigError', async (pseudoLocale, what) => {
      await writeFile(path.join(tmp, 'src/i18n/fr.json'), FR);
      const catalogs = ['src/i18n/en.json', 'src/i18n/fr.json', 'src/content/items/en.json'];
      const before = await snapshot(catalogs);
      const config = await loadConfig(tmp);
      const web = config.platforms.web!.options as { i18n: object };
      const err = await runBuild(tmp, withWeb(config, { ...web.i18n, pseudoLocale }), [webPseudoGenerator]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).field).toBe('platforms.web.options.i18n.pseudoLocale');
      expect((err as ConfigError).message).toContain(what);
      expect(await snapshot(catalogs)).toEqual(before);
      expect((await readdir(path.join(tmp, 'src/i18n'))).sort()).toEqual(['en.json', 'fr.json']);
    });

    it('refuses the default pseudo-locale when it is a configured locale', async () => {
      const config = await loadConfig(tmp);
      const err = await pseudoFiles(tmp, { ...config, locales: ['en', 'en-XA'] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).field).toBe('platforms.web.options.i18n.pseudoLocale');
      expect((err as ConfigError).message).toContain('en-XA');
    });

    it("refuses, with a BuildError, a destination that is another catalog's input", async () => {
      // catalog 2's source (src/i18n/en-XA.json) is catalog 1's pseudo-locale destination
      await writeFile(path.join(tmp, 'src/i18n/en-XA.json'), FR);
      const catalogs = ['src/i18n/en.json', 'src/i18n/en-XA.json'];
      const before = await snapshot(catalogs);
      const config = withWeb(await loadConfig(tmp), { catalogs: [{ path: 'src/i18n/{locale}.json' }, { path: 'src/i18n/{locale}-XA.json' }] });
      const err = await runBuild(tmp, config, [webPseudoGenerator]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).message).toContain('src/i18n/en-XA.json');
      expect(await snapshot(catalogs)).toEqual(before);
      expect((await readdir(path.join(tmp, 'src/i18n'))).sort()).toEqual(['en-XA.json', 'en.json']);
    });
  });

  it('throws ConfigError naming a missing source catalog', async () => {
    const config = await loadConfig(tmp);
    await rm(path.join(tmp, 'src/i18n/en.json'));
    const err = await pseudoFiles(tmp, config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('platforms.web.options.i18n.catalogs');
    expect((err as ConfigError).message).toContain('src/i18n/en.json');
  });
});
