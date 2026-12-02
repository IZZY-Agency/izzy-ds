// The registry below is a test input.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REGISTRY_PATH, RegistryError, indexRegistry, loadRegistry, type Registry } from '../../src/core/registry.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';

const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    {
      name: 'color.text.default', type: 'color', tier: 'semantic',
      names: { web: '--izzy-color-text-default', ios: 'Color.ds.textDefault', android: 'DsColor.textDefault' },
      aliases: ['--app-text'],
    },
  ],
  generated: { web: ['tokens-dist/web/tokens.css'], ios: ['tokens-dist/ios/Tokens.swift'], android: ['tokens-dist/android/Tokens.kt'] },
};

let root: string;
beforeEach(async () => {
  root = tempDir('izzy-registry-');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('indexRegistry', () => {
  it('finds a token by every name and alias', () => {
    const idx = indexRegistry(registry);
    const t = registry.tokens[0]!;
    for (const key of ['--izzy-color-text-default', 'Color.ds.textDefault', 'DsColor.textDefault', '--app-text']) {
      expect(idx.get(key)).toBe(t);
    }
    expect(idx.get('nope')).toBeUndefined();
  });
});

describe('loadRegistry', () => {
  it('round-trips', async () => {
    await writeFileSafe(root, REGISTRY_PATH, JSON.stringify(registry));
    expect(await loadRegistry(root)).toEqual(registry);
  });
  it('passes ENOENT through', async () => {
    const err = await loadRegistry(root).catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(err).not.toBeInstanceOf(RegistryError);
  });
  it('rejects bad content with RegistryError', async () => {
    await writeFileSafe(root, REGISTRY_PATH, '{not json');
    await expect(loadRegistry(root)).rejects.toBeInstanceOf(RegistryError);
    await writeFileSafe(root, REGISTRY_PATH, JSON.stringify({ ...registry, version: 2 }));
    await expect(loadRegistry(root)).rejects.toBeInstanceOf(RegistryError);
  });
  const rejection = async (r: unknown): Promise<RegistryError> => {
    await writeFileSafe(root, REGISTRY_PATH, JSON.stringify(r));
    const err = await loadRegistry(root).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(RegistryError);
    expect((err as RegistryError).name).toBe('RegistryError');
    return err as RegistryError;
  };
  it('rejects a token name outside the token-name grammar, naming the entry', async () => {
    for (const name of ['Color.text', 'color..text', 'color.', '1color', 'color.text_default', '']) {
      const err = await rejection({ ...registry, tokens: [registry.tokens[0], { ...registry.tokens[0], name }] });
      expect(err.message, name).toContain('tokens.1.name');
      expect(err.message, name).toContain(JSON.stringify(name));
    }
  });
  it('rejects a generated path that is not repo-relative POSIX, naming the entry', async () => {
    for (const bad of ['../x.css', '/abs/x.css', 'tokens-dist\\x.css', 'tokens-dist//x.css', './x.css', 'C:/x.css', '']) {
      const err = await rejection({ ...registry, generated: { ...registry.generated, ios: ['tokens-dist/ios/Tokens.swift', bad] } });
      expect(err.message, bad).toContain('generated.ios.1');
      expect(err.message, bad).toContain(JSON.stringify(bad));
    }
  });
});
