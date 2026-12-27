// Inputs are test inputs (see test/fixtures/web-pseudo/README.md).
import { cp, lstat, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pseudoCatalog, pseudoFiles } from '../../../src/adapters/web/pseudo/catalogs.js';
import { webPseudoGenerator } from '../../../src/adapters/web/pseudo/generator.js';
import { pseudoString } from '../../../src/adapters/web/pseudo/transform.js';
import { BuildError, runBuild } from '../../../src/build/run-build.js';
import { ConfigError, loadConfig, type Config } from '../../../src/core/config.js';
import { tempDir } from '../../helpers/temp.js';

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
    tmp = tempDir('pseudo-');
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

  it('names one file for every spelling of its path', async () => {
    const config = await loadConfig(tmp);
    const web = config.platforms.web!;
    const spelled = { ...config, platforms: { ...config.platforms, web: { ...web, options: { i18n: { catalogs: [{ path: './src//./i18n/{locale}.json' }] } } } } };
    expect((await pseudoFiles(tmp, spelled)).map((f) => f.path)).toEqual(['src/i18n/en-XA.json']);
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

    // The symlinks below are test inputs: a source catalog, or a folder of one, linked to its own pseudo-locale path.
    it('refuses, with a BuildError, a source catalog that is a symlink to its pseudo-locale destination', async () => {
      // en.json → en-XA.json: the catalog's bytes live at the destination, which the lexical compare can't see
      await rename(path.join(tmp, 'src/i18n/en.json'), path.join(tmp, 'src/i18n/en-XA.json'));
      await symlink('en-XA.json', path.join(tmp, 'src/i18n/en.json'));
      const catalogs = ['src/i18n/en.json', 'src/i18n/en-XA.json'];
      const before = await snapshot(catalogs);
      const err = await runBuild(tmp, await loadConfig(tmp), [webPseudoGenerator]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).message).toContain('src/i18n/en-XA.json');
      expect((err as BuildError).message).toContain('src/i18n/en.json');
      expect(await snapshot(catalogs)).toEqual(before);
      expect((await lstat(path.join(tmp, 'src/i18n/en.json'))).isSymbolicLink()).toBe(true);
    });

    it("refuses a destination whose folder is a symlink to the source catalog's folder", async () => {
      // src/i18n/{locale}/messages.json with en-XA → en: the destination is the source file by its real path
      await mkdir(path.join(tmp, 'src/i18n/en'));
      await rename(path.join(tmp, 'src/i18n/en.json'), path.join(tmp, 'src/i18n/en/messages.json'));
      await symlink('en', path.join(tmp, 'src/i18n/en-XA'));
      const before = await snapshot(['src/i18n/en/messages.json']);
      const config = withWeb(await loadConfig(tmp), { catalogs: [{ path: 'src/i18n/{locale}/messages.json' }] });
      const err = await pseudoFiles(tmp, config).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).message).toContain('src/i18n/en-XA/messages.json');
      expect(await snapshot(['src/i18n/en/messages.json'])).toEqual(before);
    });

    it('refuses a destination that is itself a symlink, wherever it leads', async () => {
      await writeFile(path.join(tmp, 'src/notes.json'), '{}\n'); // test input: not a catalog
      await symlink('../notes.json', path.join(tmp, 'src/i18n/en-XA.json'));
      const err = await pseudoFiles(tmp, await loadConfig(tmp)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).message).toContain('src/i18n/en-XA.json');
      expect((err as BuildError).message).toContain('symlink');
      expect(await readFile(path.join(tmp, 'src/notes.json'), 'utf8')).toBe('{}\n');
    });

    it('refuses a destination whose folder leads out of the repo, and passes a catalog that does', async () => {
      const outside = tempDir('pseudo-outside-');
      try {
        // test inputs: a French catalog linked to a file outside the repo (no write in the repo reaches it)
        await writeFile(path.join(outside, 'fr.json'), FR);
        await symlink(path.join(outside, 'fr.json'), path.join(tmp, 'src/i18n/fr.json'));
        expect((await pseudoFiles(tmp, await loadConfig(tmp))).map((f) => f.path)).toEqual(['src/i18n/en-XA.json', 'src/content/items/en-XA.json']);
        // a catalog folder per locale, the pseudo-locale's linked out of the repo
        await mkdir(path.join(tmp, 'src/i18n/en'));
        await rename(path.join(tmp, 'src/i18n/en.json'), path.join(tmp, 'src/i18n/en/messages.json'));
        await symlink(outside, path.join(tmp, 'src/i18n/en-XA'));
        const config = withWeb(await loadConfig(tmp), { catalogs: [{ path: 'src/i18n/{locale}/messages.json' }] });
        const err = await pseudoFiles(tmp, config).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BuildError);
        expect((err as BuildError).message).toContain('src/i18n/en-XA/messages.json');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });

    it('refuses a configured catalog that is a dangling symlink to the destination', async () => {
      // fr.json → en-XA.json, which doesn't exist yet: the build would create the French catalog's bytes
      await symlink('en-XA.json', path.join(tmp, 'src/i18n/fr.json'));
      const err = await pseudoFiles(tmp, await loadConfig(tmp)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildError);
      expect((err as BuildError).message).toContain('src/i18n/fr.json');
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
