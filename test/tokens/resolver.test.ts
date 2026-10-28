// Resolver documents, refs, brand and file names in this suite are test inputs, edited on a copy of the
// test/fixtures/tokens/basic fixture (see test/helpers/tokens-fixture.ts). None of them is a real brand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/core/config.js';
import { UnsafePathError } from '../../src/core/safe-fs.js';
import { KitFileError, TokenSourceError } from '../../src/tokens/errors.js';
import {
  APPEARANCES,
  RESOLVER_FILE,
  RESOLVER_PATH,
  TOKENS_DIR,
  loadResolver,
  permutationsOf,
} from '../../src/tokens/resolver.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

type Json = Record<string, any>;

let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

// Rewrites the copy's resolver document through `edit`.
function editResolver(edit: (doc: Json) => void, rel = RESOLVER_PATH): void {
  const file = path.join(root, rel);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  edit(doc);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}

async function rejection(file = RESOLVER_PATH, tokensDir?: string): Promise<TokenSourceError> {
  const err = await loadResolver(root, tokensDir).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(TokenSourceError);
  const e = err as TokenSourceError;
  expect(e.name).toBe('TokenSourceError');
  expect(e.file).toBe(file);
  return e;
}

async function expectRejectedAt(at: string, ...words: string[]): Promise<void> {
  const e = await rejection();
  expect(e.path).toBe(at);
  expect(e.message.startsWith(`${RESOLVER_PATH}: ${at}: `), e.message).toBe(true);
  for (const w of words) expect(e.message).toContain(w);
}

const file = (f: string) => ({ kind: 'file', file: f });

describe('token errors', () => {
  it('formats a TokenSourceError as <file>: [<path>: ][<brand>/<appearance>: ]<reason>', () => {
    const plain = new TokenSourceError('tokens/a.tokens.json', 'bad value');
    expect(plain.message).toBe('tokens/a.tokens.json: bad value');
    expect([plain.file, plain.path, plain.permutation]).toEqual(['tokens/a.tokens.json', undefined, undefined]);

    const permutation = { brand: 'fixture-a', appearance: 'dark' };
    const full = new TokenSourceError('tokens/a.tokens.json', 'bad value', { path: 'color.text.default', permutation });
    expect(full.message).toBe('tokens/a.tokens.json: color.text.default: fixture-a/dark: bad value');
    expect([full.file, full.path, full.permutation]).toEqual(['tokens/a.tokens.json', 'color.text.default', permutation]);
    expect(full).toBeInstanceOf(Error);
    expect(full.name).toBe('TokenSourceError');

    expect(new TokenSourceError('tokens/a.tokens.json', 'bad value', { permutation }).message).toBe(
      'tokens/a.tokens.json: fixture-a/dark: bad value',
    );
  });

  it('formats a KitFileError as <file>: <field>: <reason>', () => {
    const e = new KitFileError('tokens/contrast.json', 'pairs[0]', 'bad');
    expect(e.message).toBe('tokens/contrast.json: pairs[0]: bad');
    expect([e.file, e.field, e.name]).toEqual(['tokens/contrast.json', 'pairs[0]', 'KitFileError']);
    expect(e).toBeInstanceOf(Error);
  });
});

describe('loadResolver', () => {
  it('names the home paths and the appearances', () => {
    expect(TOKENS_DIR).toBe('tokens');
    expect(RESOLVER_FILE).toBe('izzy-ds.resolver.json');
    expect(RESOLVER_PATH).toBe(`${TOKENS_DIR}/${RESOLVER_FILE}`);
    expect(APPEARANCES).toEqual(['light', 'dark', 'high-contrast', 'dark-high-contrast']);
  });

  it('ships a fixture whose config is a valid Plan 0 config', () => {
    const config = parseConfig(fs.readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8'));
    expect([config.role, config.prefix, config.outputs]).toEqual(['both', 'fx', ['web']]);
  });

  it('loads the fixture', async () => {
    const doc = await loadResolver(root);
    expect(doc.name).toBe('Fixture System');
    expect(doc.description).toBe('Test input for izzy-ds tests. Not a real brand.');
    expect(doc.defaultBrand).toBe('fixture-a');
    expect(Object.keys(doc.brands)).toEqual(['fixture-a', 'fixture-b']);
    expect(Object.keys(doc.appearances)).toEqual(['light', 'dark']);
    expect(doc.defaultAppearance).toBe('light');
    expect(Object.keys(doc.overrides)).toEqual(['fixture-b.dark']);
    expect(doc.foundation).toEqual([
      file('tokens/foundation/scale.tokens.json'),
      file('tokens/foundation/components.tokens.json'),
    ]);
    expect(doc.brands['fixture-b']).toEqual([file('tokens/brands/fixture-b.tokens.json')]);
    expect(doc.appearances.dark).toEqual([file('tokens/appearance/dark.tokens.json')]);
    expect(doc.overrides['fixture-b.dark']).toEqual([file('tokens/overrides/fixture-b.dark.tokens.json')]);
  });

  it('computes every permutation and its brand-appearance input', async () => {
    const perms = permutationsOf(await loadResolver(root));
    expect(perms.map((p) => p.input)).toEqual([
      { brand: 'fixture-a', appearance: 'light' },
      { brand: 'fixture-a', appearance: 'dark' },
      { brand: 'fixture-b', appearance: 'light' },
      { brand: 'fixture-b', appearance: 'dark' },
    ]);
    expect(perms[0]!.resolverInput).toEqual({ brand: 'fixture-a', appearance: 'light', 'brand-appearance': 'none' });
    expect(perms[2]!.resolverInput).toEqual({ brand: 'fixture-b', appearance: 'light', 'brand-appearance': 'none' });
    expect(perms[3]!.resolverInput).toEqual({ brand: 'fixture-b', appearance: 'dark', 'brand-appearance': 'fixture-b.dark' });
  });

  it('omits the brand-appearance input when the modifier is absent', async () => {
    editResolver((d) => {
      delete d.modifiers['brand-appearance'];
      d.resolutionOrder.pop();
    });
    const doc = await loadResolver(root);
    expect(doc.overrides).toEqual({});
    const perms = permutationsOf(doc);
    expect(perms).toHaveLength(4);
    for (const p of perms) expect(p.resolverInput).toEqual({ brand: p.input.brand, appearance: p.input.appearance });
  });

  it('omits the brand-appearance input when the modifier has only none', async () => {
    // The modifier's default is always "none", so a DTCG input may leave it out.
    editResolver((d) => void delete d.modifiers['brand-appearance'].contexts['fixture-b.dark']);
    const doc = await loadResolver(root);
    expect(doc.overrides).toEqual({});
    const perms = permutationsOf(doc);
    expect(perms).toHaveLength(4);
    for (const p of perms) expect(p.resolverInput).toEqual({ brand: p.input.brand, appearance: p.input.appearance });
  });

  it('defaults the appearance when the modifier has no default', async () => {
    editResolver((d) => {
      delete d.modifiers.appearance.default;
    });
    expect((await loadResolver(root)).defaultAppearance).toBe('light');

    // `high-contrast` first in the file: the default is the first context in APPEARANCES order, not file order.
    editResolver((d) => {
      const dark = d.modifiers.appearance.contexts.dark;
      d.modifiers.appearance.contexts = { 'high-contrast': dark, dark };
    });
    const doc = await loadResolver(root);
    expect(doc.defaultAppearance).toBe('dark');
    expect(Object.keys(doc.appearances)).toEqual(['dark', 'high-contrast']);
  });

  it('refuses a missing resolver and one that is not JSON', async () => {
    fs.rmSync(path.join(root, RESOLVER_PATH));
    expect((await rejection()).message).toBe(`${RESOLVER_PATH}: not found`);
    fs.writeFileSync(path.join(root, RESOLVER_PATH), '{ "version": ');
    expect((await rejection()).message).toContain(`${RESOLVER_PATH}: not valid JSON`);
  });

  // A committed tokens/ symlink is repo content, so it is a TokenSourceError. Creating symlinks needs elevated
  // rights on Windows.
  describe.skipIf(process.platform === 'win32')('refuses a tokens/ symlink that does not stay a directory inside the repo', () => {
    let outside: string; // a directory outside the copy, holding the moved tokens/
    beforeEach(() => {
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'izzy-ds-tokens-outside-'));
    });
    afterEach(() => {
      fs.rmSync(outside, { recursive: true, force: true });
    });
    async function expectTokensDirRefused(): Promise<void> {
      const e = await rejection();
      expect(e.path).toBeUndefined();
      expect(e.message.startsWith(`${RESOLVER_PATH}: tokens/ is not a directory inside the repo: `), e.message).toBe(true);
    }

    it('pointing outside the repo', async () => {
      fs.renameSync(path.join(root, 'tokens'), path.join(outside, 'tokens'));
      fs.symlinkSync(path.join(outside, 'tokens'), path.join(root, 'tokens'));
      await expectTokensDirRefused();
    });
    it('dangling', async () => {
      fs.rmSync(path.join(root, 'tokens'), { recursive: true });
      fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'tokens'));
      await expectTokensDirRefused();
    });
    it('looping', async () => {
      fs.rmSync(path.join(root, 'tokens'), { recursive: true });
      fs.symlinkSync('tokens-loop', path.join(root, 'tokens'));
      fs.symlinkSync('tokens', path.join(root, 'tokens-loop'));
      await expectTokensDirRefused();
    });
  });

  it('throws UnsafePathError for a tokensDir argument that is not a repo-relative POSIX path', async () => {
    // A caller bug, not repo content: homeLayout never produces one.
    for (const bad of ['../tokens', '/tokens', 'tokens/', 'a\\tokens'])
      await expect(loadResolver(root, bad), bad).rejects.toBeInstanceOf(UnsafePathError);
  });

  describe('rejects a document outside the izzy-ds profile', () => {
    const cases: [string, (d: Json) => void, string, ...string[]][] = [
      ['version 2025.07', (d) => void (d.version = '2025.07'), 'version', '"2025.10"'],
      ['a missing name', (d) => void delete d.name, 'name', 'required'],
      ['an empty name', (d) => void (d.name = ' '), 'name'],
      ['an unknown top-level key', (d) => void (d.extra = true), 'extra', '"extra"'],
      [
        'an unknown modifier',
        (d) => void (d.modifiers.density = { contexts: { compact: [], regular: [] }, default: 'regular' }),
        'modifiers.density',
        '"density"',
      ],
      [
        'appearance before brand in resolutionOrder',
        (d) => void d.resolutionOrder.splice(1, 2, d.resolutionOrder[2], d.resolutionOrder[1]),
        'resolutionOrder[1]',
        '#/modifiers/brand',
      ],
      [
        'an inline item in resolutionOrder',
        (d) => void (d.resolutionOrder[0] = { type: 'set', name: 'foundation', sources: [] }),
        'resolutionOrder[0]',
        'inline',
      ],
      [
        'a brand-appearance modifier missing from resolutionOrder',
        (d) => void d.resolutionOrder.pop(),
        'resolutionOrder',
        '#/modifiers/brand-appearance',
      ],
      [
        'an appearance context outside APPEARANCES',
        (d) => void (d.modifiers.appearance.contexts.sepia = [{ $ref: 'appearance/light.tokens.json' }]),
        'modifiers.appearance.contexts.sepia',
        '"sepia"',
      ],
      ['a brand without a default', (d) => void delete d.modifiers.brand.default, 'modifiers.brand.default'],
      [
        'a brand default that is not a context',
        (d) => void (d.modifiers.brand.default = 'fixture-c'),
        'modifiers.brand.default',
        '"fixture-c"',
      ],
      [
        'an appearance default that is not a context',
        (d) => void (d.modifiers.appearance.default = 'high-contrast'),
        'modifiers.appearance.default',
        '"high-contrast"',
      ],
      [
        'a brand context that is not a valid name',
        (d) => void (d.modifiers.brand.contexts.Fixture_A = [{ $ref: 'brands/fixture-a.tokens.json' }]),
        'modifiers.brand.contexts.Fixture_A',
        '"Fixture_A"',
      ],
      ['a brand with zero contexts', (d) => void (d.modifiers.brand.contexts = {}), 'modifiers.brand.contexts'],
      ['an appearance with zero contexts', (d) => void (d.modifiers.appearance.contexts = {}), 'modifiers.appearance.contexts'],
      [
        'a context that is not a list of sources',
        (d) => void (d.modifiers.brand.contexts['fixture-b'] = { $ref: 'brands/fixture-b.tokens.json' }),
        'modifiers.brand.contexts.fixture-b',
      ],
      [
        'a brand-appearance default other than none',
        (d) => void (d.modifiers['brand-appearance'].default = 'fixture-b.dark'),
        'modifiers.brand-appearance.default',
        '"none"',
      ],
      [
        'a brand-appearance without a default',
        (d) => void delete d.modifiers['brand-appearance'].default,
        'modifiers.brand-appearance.default',
        '"none"',
      ],
      [
        'a brand-appearance without a none context',
        (d) => void delete d.modifiers['brand-appearance'].contexts.none,
        'modifiers.brand-appearance.contexts',
        '"none"',
      ],
      [
        'a non-empty none context',
        (d) => void (d.modifiers['brand-appearance'].contexts.none = [{ $ref: 'overrides/fixture-b.dark.tokens.json' }]),
        'modifiers.brand-appearance.contexts.none',
      ],
      [
        'a brand-appearance context for an unknown brand',
        (d) => void (d.modifiers['brand-appearance'].contexts['fixture-c.dark'] = [{ $ref: 'overrides/fixture-b.dark.tokens.json' }]),
        'modifiers.brand-appearance.contexts.fixture-c.dark',
        '"fixture-c"',
      ],
      [
        'a brand-appearance context for an unknown appearance',
        (d) => void (d.modifiers['brand-appearance'].contexts['fixture-a.sepia'] = [{ $ref: 'overrides/fixture-b.dark.tokens.json' }]),
        'modifiers.brand-appearance.contexts.fixture-a.sepia',
        '"sepia"',
      ],
      [
        'a brand-appearance context that is not <brand>.<appearance>',
        (d) => void (d.modifiers['brand-appearance'].contexts['fixture-b'] = [{ $ref: 'overrides/fixture-b.dark.tokens.json' }]),
        'modifiers.brand-appearance.contexts.fixture-b',
      ],
      [
        'a source that is neither a reference nor a token group',
        (d) => void (d.sets.foundation.sources[1] = 'foundation/components.tokens.json'),
        'sets.foundation.sources[1]',
      ],
    ];
    for (const [label, edit, at, ...words] of cases) {
      it(label, async () => {
        editResolver(edit);
        await expectRejectedAt(at, ...words);
      });
    }
  });

  it('accepts a one-context appearance modifier', async () => {
    editResolver((d) => {
      d.modifiers.appearance.contexts = { dark: d.modifiers.appearance.contexts.dark };
      d.modifiers.appearance.default = 'dark';
    });
    const doc = await loadResolver(root);
    expect(Object.keys(doc.appearances)).toEqual(['dark']);
    expect(doc.defaultAppearance).toBe('dark');
    expect(permutationsOf(doc).map((p) => p.input)).toEqual([
      { brand: 'fixture-a', appearance: 'dark' },
      { brand: 'fixture-b', appearance: 'dark' },
    ]);
  });

  it('accepts a dark-high-contrast appearance', async () => {
    editResolver((d) => {
      d.modifiers.appearance.contexts['dark-high-contrast'] = [{ $ref: 'appearance/dark.tokens.json' }];
      d.modifiers['brand-appearance'].contexts['fixture-a.dark-high-contrast'] = [{ $ref: 'overrides/fixture-b.dark.tokens.json' }];
    });
    const doc = await loadResolver(root);
    expect(Object.keys(doc.overrides)).toEqual(['fixture-a.dark-high-contrast', 'fixture-b.dark']);
    const perms = permutationsOf(doc);
    expect(perms.map((p) => `${p.input.brand}/${p.input.appearance}`)).toEqual([
      'fixture-a/light',
      'fixture-a/dark',
      'fixture-a/dark-high-contrast',
      'fixture-b/light',
      'fixture-b/dark',
      'fixture-b/dark-high-contrast',
    ]);
    expect(perms[2]!.resolverInput).toEqual({
      brand: 'fixture-a',
      appearance: 'dark-high-contrast',
      'brand-appearance': 'fixture-a.dark-high-contrast',
    });
    expect(perms[5]!.resolverInput['brand-appearance']).toBe('none');
  });

  it("loads from a consumer's tokens dir", async () => {
    fs.mkdirSync(path.join(root, '.izzy-ds/home'), { recursive: true });
    fs.renameSync(path.join(root, 'tokens'), path.join(root, '.izzy-ds/home/tokens'));
    const doc = await loadResolver(root, '.izzy-ds/home/tokens');
    expect(doc.foundation[0]).toEqual(file('.izzy-ds/home/tokens/foundation/scale.tokens.json'));
    expect(doc.overrides['fixture-b.dark']).toEqual([file('.izzy-ds/home/tokens/overrides/fixture-b.dark.tokens.json')]);

    // Errors name the consumer's resolver path; the home default finds nothing there.
    editResolver((d) => void (d.version = '2025.07'), '.izzy-ds/home/tokens/izzy-ds.resolver.json');
    expect((await rejection('.izzy-ds/home/tokens/izzy-ds.resolver.json', '.izzy-ds/home/tokens')).path).toBe('version');
    expect((await rejection()).message).toBe(`${RESOLVER_PATH}: not found`);
  });

  it('accepts a one-context brand modifier', async () => {
    editResolver((d) => {
      delete d.modifiers.brand.contexts['fixture-b'];
      delete d.modifiers['brand-appearance'].contexts['fixture-b.dark'];
    });
    const doc = await loadResolver(root);
    expect(Object.keys(doc.brands)).toEqual(['fixture-a']);
    expect(permutationsOf(doc).map((p) => p.input)).toEqual([
      { brand: 'fixture-a', appearance: 'light' },
      { brand: 'fixture-a', appearance: 'dark' },
    ]);
  });

  it('accepts inline token groups as sources', async () => {
    const accent = { palette: { accent: { '600': { $type: 'color', $value: { colorSpace: 'srgb', components: [0, 0.2, 0.6] } } } } };
    const motion = { motion: { duration: { slow: { $type: 'duration', $value: { value: 300, unit: 'ms' } } } } };
    editResolver((d) => {
      d.modifiers.brand.contexts['fixture-a'].push(accent);
      d.sets.foundation.sources.push(motion);
    });
    const doc = await loadResolver(root);
    expect(doc.brands['fixture-a']).toEqual([
      file('tokens/brands/fixture-a.tokens.json'),
      { kind: 'inline', tokens: accent, at: 'modifiers.brand.contexts.fixture-a[1]' },
    ]);
    expect(doc.foundation[2]).toEqual({ kind: 'inline', tokens: motion, at: 'sets.foundation.sources[2]' });
  });

  // Review Focus 1: a resolver $ref that leaves tokens/.
  describe('refuses refs that leave tokens/', () => {
    const at = 'modifiers.brand.contexts.fixture-a[0]';
    const refs = [
      '../outside.tokens.json',
      '/etc/x.tokens.json',
      'https://example.com/x.tokens.json',
      'brands\\fixture-a.tokens.json',
      'brands/../brands/fixture-a.tokens.json',
      'brands/fixture-a.tokens.json#/palette',
      'brands/fixture-a.tokens.json?x=1',
      'C:/x.tokens.json',
      './brands/fixture-a.tokens.json',
      'brands//fixture-a.tokens.json',
      '',
      'tests/core.json',
      'brands/missing.tokens.json',
    ];
    for (const ref of refs) {
      it(JSON.stringify(ref), async () => {
        fs.writeFileSync(path.join(root, 'outside.tokens.json'), '{}\n'); // test input: a token file outside tokens/
        editResolver((d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: ref }));
        await expectRejectedAt(at, JSON.stringify(ref));
      });
    }

    it('a $ref object with a sibling key', async () => {
      editResolver(
        (d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: 'brands/fixture-a.tokens.json', $description: 'x' }),
      );
      await expectRejectedAt(at, JSON.stringify('brands/fixture-a.tokens.json'), '"$description"');
    });

    it('a $ref that is not a string', async () => {
      editResolver((d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: 5 }));
      await expectRejectedAt(at);
    });

    it('a ref to a directory', async () => {
      fs.mkdirSync(path.join(root, 'tokens/dir.tokens.json'));
      editResolver((d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: 'dir.tokens.json' }));
      await expectRejectedAt(at, JSON.stringify('dir.tokens.json'));
    });

    // Creating symlinks needs elevated rights on Windows.
    it.skipIf(process.platform === 'win32')('a symlink inside tokens/ that points elsewhere in the repo', async () => {
      fs.writeFileSync(path.join(root, 'secret.tokens.json'), '{}\n'); // test input
      fs.symlinkSync(path.join(root, 'secret.tokens.json'), path.join(root, 'tokens/link.tokens.json'));
      editResolver((d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: 'link.tokens.json' }));
      await expectRejectedAt(at, JSON.stringify('link.tokens.json'));
    });

    it.skipIf(process.platform === 'win32')('but follows a symlink that stays inside tokens/', async () => {
      fs.symlinkSync('fixture-a.tokens.json', path.join(root, 'tokens/brands/alias.tokens.json'));
      editResolver((d) => void (d.modifiers.brand.contexts['fixture-a'][0] = { $ref: 'brands/alias.tokens.json' }));
      expect((await loadResolver(root)).brands['fixture-a']).toEqual([file('tokens/brands/alias.tokens.json')]);
    });
  });
});
