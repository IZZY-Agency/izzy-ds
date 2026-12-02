// Token documents and names in this suite are test inputs from test/fixtures/tokens/basic (prefix fx), not a real brand.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NameCollisionError, platformNames } from '../../src/core/names.js';
import { loadRegistry, REGISTRY_PATH, type Registry } from '../../src/core/registry.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import type { ResolvedSet } from '../../src/core/seams.js';
import { ALIASES_PATH, loadAliases, renderAliasesCss } from '../../src/tokens/aliases.js';
import { KitFileError } from '../../src/tokens/errors.js';
import { buildRegistry, renderRegistry } from '../../src/tokens/registry-build.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

const GENERATED = { web: ['tokens-dist/css/aliases.css', 'tokens-dist/css/a.css'], ios: [], android: [] };
const ALIASES = { web: { '--legacy-gap': 'space.inline.md' } };

let root: string;
let set: ResolvedSet;
beforeEach(async () => {
  root = await copyFixture('basic');
  set = (await loadTokenSource(root)).set;
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

// The default permutation of `set` with one more semantic token.
function withToken(name: string): ResolvedSet {
  const permutations = set.permutations.map((p) => {
    if (p.input.brand !== set.defaultPermutation.brand || p.input.appearance !== set.defaultPermutation.appearance) return p;
    const tokens = new Map(p.tokens);
    tokens.set(name, { name, type: 'color', tier: 'semantic', value: null });
    return { ...p, tokens };
  });
  return { ...set, permutations };
}

async function failure(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (e) {
    return e;
  }
  throw new Error('did not throw');
}

describe('buildRegistry', () => {
  it('lists semantic and component tokens only', () => {
    const r = buildRegistry(set, 'fx', ALIASES, GENERATED);
    expect(r.tokens.map((t) => t.name)).toEqual([
      'breakpoint.md', 'button.primary.background', 'button.primary.focus-ring', 'button.primary.radius',
      'color.action.primary', 'color.surface.default', 'color.text.default', 'color.text.on-action',
      'motion.duration.fast', 'radius.control', 'shadow.raised', 'space.inline.md', 'typography.body',
    ]);
  });

  it('uses Plan 0 platform names and attaches aliases', () => {
    const r = buildRegistry(set, 'fx', ALIASES, GENERATED);
    expect(r.tokens.find((t) => t.name === 'color.text.default')).toEqual({
      name: 'color.text.default',
      type: 'color',
      tier: 'semantic',
      names: platformNames('color.text.default', 'color', 'fx'),
      aliases: [],
    });
    expect(r.tokens.find((t) => t.name === 'space.inline.md')!.aliases).toEqual(['--legacy-gap']);
    expect(r.prefix).toBe('fx');
    expect(r.version).toBe(1);
  });

  it('sorts the generated lists', () => {
    expect(buildRegistry(set, 'fx', ALIASES, GENERATED).generated.web).toEqual(['tokens-dist/css/a.css', 'tokens-dist/css/aliases.css']);
  });

  it('round-trips through loadRegistry', async () => {
    const r = buildRegistry(set, 'fx', ALIASES, GENERATED);
    await writeFileSafe(root, REGISTRY_PATH, renderRegistry(r));
    const loaded = await loadRegistry(root);
    expect(loaded).toEqual(buildRegistry(set, 'fx', ALIASES, { ...GENERATED, web: [...GENERATED.web].sort() }));
    expect(Object.keys(loaded.generated).sort()).toEqual(['android', 'ios', 'web']);
    expect(renderRegistry(r).endsWith('}\n')).toBe(true);
  });

  it('propagates platform collisions', () => {
    // color.text-default and color.text.default are both --fx-color-text-default
    expect(() => buildRegistry(withToken('color.text-default'), 'fx', ALIASES, GENERATED)).toThrow(NameCollisionError);
  });

  it.each([['space.3'], ['no.such-token']])('rejects an alias to %s', (target) => {
    const err = (() => {
      try {
        buildRegistry(set, 'fx', { web: { '--legacy-gap': target } }, GENERATED);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(KitFileError);
    expect(err).toMatchObject({ file: 'tokens/aliases.json', field: 'web.--legacy-gap' });
  });

  it('accepts an alias that differs from a token web name only in case', () => {
    // CSS custom properties are case-sensitive, so --FX-color-text-default is a different property.
    const aliases = { web: { '--FX-color-text-default': 'color.text.default' } };
    const r = buildRegistry(set, 'fx', aliases, GENERATED);
    expect(r.tokens.find((t) => t.name === 'color.text.default')!.aliases).toEqual(['--FX-color-text-default']);
  });

  it('rejects an alias that is a token web name', () => {
    const err = (() => {
      try {
        buildRegistry(set, 'fx', { web: { '--fx-color-text-default': 'space.inline.md' } }, GENERATED);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(NameCollisionError);
    expect(err).toMatchObject({ platform: 'web', names: ['--fx-color-text-default', 'color.text.default'] });
  });
});

describe('renderRegistry', () => {
  it('pins the output byte for byte', () => {
    // Test input: a hand-written registry, not built from the fixture.
    const r: Registry = {
      version: 1,
      prefix: 'fx',
      tokens: [
        { name: 'color.text.default', type: 'color', tier: 'semantic', names: { web: '--fx-color-text-default', ios: 'Color.ds.textDefault', android: 'DsColor.textDefault' }, aliases: [] },
        { name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--fx-space-inline-md', ios: 'DS.Space.inlineMd', android: 'DsSpace.inlineMd' }, aliases: ['--legacy-gap'] },
      ],
      generated: { web: ['tokens-dist/css/aliases.css'], ios: [], android: [] },
    };
    expect(renderRegistry(r)).toBe(`{
  "version": 1,
  "prefix": "fx",
  "tokens": [
    {
      "name": "color.text.default",
      "type": "color",
      "tier": "semantic",
      "names": {
        "web": "--fx-color-text-default",
        "ios": "Color.ds.textDefault",
        "android": "DsColor.textDefault"
      },
      "aliases": []
    },
    {
      "name": "space.inline.md",
      "type": "dimension",
      "tier": "semantic",
      "names": {
        "web": "--fx-space-inline-md",
        "ios": "DS.Space.inlineMd",
        "android": "DsSpace.inlineMd"
      },
      "aliases": [
        "--legacy-gap"
      ]
    }
  ],
  "generated": {
    "web": [
      "tokens-dist/css/aliases.css"
    ],
    "ios": [],
    "android": []
  }
}
`);
  });
});

describe('loadAliases', () => {
  it('reads the fixture file', async () => {
    expect(ALIASES_PATH).toBe('tokens/aliases.json');
    expect(await loadAliases(root)).toEqual(ALIASES);
  });

  it('is empty for a repo without tokens/aliases.json', async () => {
    fs.rmSync(path.join(root, ALIASES_PATH));
    expect(await loadAliases(root)).toEqual({ web: {} });
  });

  it('rejects an alias named --a b', async () => {
    fs.writeFileSync(path.join(root, ALIASES_PATH), JSON.stringify({ version: 1, web: { '--a b': 'space.inline.md' } }));
    expect(await failure(() => loadAliases(root))).toBeInstanceOf(KitFileError);
  });

  it.each([
    ['wrong version', { version: 2, web: {} }],
    ['unknown key', { version: 1, web: {}, ios: {} }],
    ['non-string target', { version: 1, web: { '--a': 3 } }],
  ])('rejects %s', async (_n, doc) => {
    fs.writeFileSync(path.join(root, ALIASES_PATH), JSON.stringify(doc));
    expect(await failure(() => loadAliases(root))).toMatchObject({ name: 'KitFileError', file: 'tokens/aliases.json' });
  });

  it('rejects invalid JSON', async () => {
    fs.writeFileSync(path.join(root, ALIASES_PATH), '{');
    expect(await failure(() => loadAliases(root))).toBeInstanceOf(KitFileError);
  });
});

describe('renderAliasesCss', () => {
  it('renders the alias declarations', () => {
    const r = buildRegistry(set, 'fx', ALIASES, GENERATED);
    expect(renderAliasesCss(ALIASES, r)).toBe(
      '/* Generated by izzy-ds from tokens/aliases.json. Do not edit. */\n:root {\n  --legacy-gap: var(--fx-space-inline-md);\n}\n',
    );
  });
});
