// Inputs are test inputs (see test/fixtures/web-pseudo/README.md).
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pseudoCatalog, pseudoFiles } from '../../../src/adapters/web/pseudo/catalogs.js';
import { pseudoString } from '../../../src/adapters/web/pseudo/transform.js';
import { ConfigError, loadConfig } from '../../../src/core/config.js';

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

  it('throws ConfigError naming a missing source catalog', async () => {
    const config = await loadConfig(tmp);
    await rm(path.join(tmp, 'src/i18n/en.json'));
    const err = await pseudoFiles(tmp, config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('platforms.web.options.i18n.catalogs');
    expect((err as ConfigError).message).toContain('src/i18n/en.json');
  });
});
