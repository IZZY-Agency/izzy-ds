// Token documents, names and values in this suite are test inputs, edited on a copy of the
// test/fixtures/tokens/basic fixture (see test/helpers/tokens-fixture.ts). None of them is a real brand.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { readTextSafe } from '../../src/core/safe-fs.js';
import type { ResolvedSet, ResolvedToken } from '../../src/core/seams.js';
import { tokenResolvers } from '../../src/core/token-resolvers.js';
import { TokenSourceError } from '../../src/tokens/errors.js';
import { loadTokenSource, tokenSourceResolver } from '../../src/tokens/resolve.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

// readTextSafe is wrapped, not replaced, so a test can count the reads.
vi.mock(import('../../src/core/safe-fs.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readTextSafe: vi.fn(actual.readTextSafe) };
});

type Json = Record<string, any>;

const SCALE = 'tokens/foundation/scale.tokens.json';
const COMPONENTS = 'tokens/foundation/components.tokens.json';
const BRAND_A = 'tokens/brands/fixture-a.tokens.json';
const BRAND_B = 'tokens/brands/fixture-b.tokens.json';
const LIGHT = 'tokens/appearance/light.tokens.json';
const DARK = 'tokens/appearance/dark.tokens.json';
const OVERRIDE = 'tokens/overrides/fixture-b.dark.tokens.json';

let roots: string[] = [];
let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
  roots = [root];
});
afterEach(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

// Rewrites one JSON file of the copy through `edit`.
function editJson(rel: string, edit: (doc: Json) => void): void {
  const file = path.join(root, rel);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  edit(doc);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}

const tier = (t: string) => ({ 'agency.izzy.ds': { tier: t } });
const px = (value: number) => ({ value, unit: 'px' });
const srgb = (...components: number[]) => ({ colorSpace: 'srgb', components });

async function failure(tokensDir?: string): Promise<TokenSourceError> {
  const err = await loadTokenSource(root, tokensDir).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(TokenSourceError);
  return err as TokenSourceError;
}

function tokenIn(set: ResolvedSet, brand: string, appearance: string, name: string): ResolvedToken {
  const p = set.permutations.find((x) => x.input.brand === brand && x.input.appearance === appearance);
  expect(p, `${brand}/${appearance}`).toBeDefined();
  const t = p!.tokens.get(name);
  expect(t, `${name} in ${brand}/${appearance}`).toBeDefined();
  return t!;
}
const componentsOf = (t: ResolvedToken) => (t.value as { components: unknown[] }).components;

const PERMUTATIONS = [
  { brand: 'fixture-a', appearance: 'light' },
  { brand: 'fixture-a', appearance: 'dark' },
  { brand: 'fixture-b', appearance: 'light' },
  { brand: 'fixture-b', appearance: 'dark' },
];

describe('loadTokenSource', () => {
  it('resolves every permutation', async () => {
    const source = await loadTokenSource(root);
    expect(source.name).toBe('Fixture System');
    expect(source.description).toBe('Test input for izzy-ds tests. Not a real brand.');
    const { set } = source;
    expect(set.brands).toEqual(['fixture-a', 'fixture-b']);
    expect(set.appearances).toEqual(['light', 'dark']);
    expect(set.defaultPermutation).toEqual({ brand: 'fixture-a', appearance: 'light' });
    expect(set.permutations.map((p) => p.input)).toEqual(PERMUTATIONS);
    for (const p of set.permutations) expect(p.tokens.size).toBe(23);
  });

  it('applies the brand-appearance override only to its permutation', async () => {
    const { set } = await loadTokenSource(root);
    expect(componentsOf(tokenIn(set, 'fixture-b', 'dark', 'color.action.primary'))).toEqual([0.4, 0, 0]);
    expect(componentsOf(tokenIn(set, 'fixture-b', 'light', 'color.action.primary'))).toEqual([0.6, 0, 0]);
    expect(componentsOf(tokenIn(set, 'fixture-a', 'dark', 'color.action.primary'))).toEqual([0, 0.4, 0.8]);
    // The override replaces the alias whole, and what aliases it follows.
    expect(tokenIn(set, 'fixture-b', 'dark', 'color.action.primary').aliasOf).toBeUndefined();
    expect(componentsOf(tokenIn(set, 'fixture-b', 'dark', 'button.primary.background'))).toEqual([0.4, 0, 0]);
  });

  it('records aliasOf, type and tier', async () => {
    const { set } = await loadTokenSource(root);
    const text = tokenIn(set, 'fixture-a', 'light', 'color.text.default');
    expect(text.value).toEqual(tokenIn(set, 'fixture-a', 'light', 'palette.neutral.950').value);
    expect(text).toEqual({
      name: 'color.text.default',
      type: 'color',
      tier: 'semantic',
      value: { colorSpace: 'srgb', components: [0.2, 0.2, 0.2], hex: '#333333' },
      aliasOf: 'palette.neutral.950',
    });
    // aliasOf is the token referenced, not the end of the chain.
    expect(tokenIn(set, 'fixture-a', 'light', 'button.primary.background')).toMatchObject({
      type: 'color',
      tier: 'component',
      aliasOf: 'color.action.primary',
    });
    expect(tokenIn(set, 'fixture-a', 'light', 'space.2')).toEqual({ name: 'space.2', type: 'dimension', tier: 'primitive', value: px(8) });
  });

  it('resolves aliases inside composites', async () => {
    const { set } = await loadTokenSource(root);
    const body = tokenIn(set, 'fixture-b', 'light', 'typography.body');
    expect(body.value).toEqual({
      fontFamily: ['serif'],
      fontSize: { value: 16, unit: 'px' },
      fontWeight: 400,
      letterSpacing: { value: 0, unit: 'px' },
      lineHeight: 1.5,
    });
    expect(body.aliasOf).toBeUndefined();
    expect(body.type).toBe('typography');
    const shadow = tokenIn(set, 'fixture-b', 'dark', 'shadow.raised').value as { color: { components: unknown } };
    expect(shadow.color.components).toEqual([0, 0, 0.2]);
  });

  it('resolves references in dashArray items, border properties, shadow layers and gradient stops', async () => {
    editJson(SCALE, (d) => {
      d.stroke = {
        $type: 'strokeStyle',
        $extensions: tier('semantic'),
        dashed: { $value: { dashArray: ['{space.2}', px(2)], lineCap: 'round' } },
      };
      d.border = {
        $type: 'border',
        $extensions: tier('semantic'),
        focus: { $value: { color: '{palette.accent.500}', width: '{radius.1}', style: '{stroke.dashed}' } },
      };
      d.elevation = {
        $type: 'shadow',
        $extensions: tier('semantic'),
        layered: {
          $value: [
            { color: '{palette.neutral.950}', offsetX: px(0), offsetY: '{space.2}', blur: px(4), spread: px(0) },
            { color: '{palette.accent.500}', offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0), inset: true },
          ],
        },
      };
      d.gradient = {
        $type: 'gradient',
        $extensions: tier('semantic'),
        brand: {
          $value: [
            { color: '{palette.neutral.50}', position: 0 },
            { color: '{palette.accent.500}', position: '{font.line-height.body}' },
          ],
        },
      };
    });
    const { set } = await loadTokenSource(root);
    const neutral50 = { colorSpace: 'srgb', components: [1, 1, 0.8], hex: '#ffffcc' };
    const neutral950 = { colorSpace: 'srgb', components: [0, 0, 0.2], hex: '#000033' };
    const accent = { colorSpace: 'srgb', components: [0.6, 0, 0], hex: '#990000' };
    const dashed = { dashArray: [px(8), px(2)], lineCap: 'round' };
    expect(tokenIn(set, 'fixture-b', 'light', 'stroke.dashed').value).toEqual(dashed);
    expect(tokenIn(set, 'fixture-b', 'light', 'border.focus').value).toEqual({ color: accent, width: px(4), style: dashed });
    expect(tokenIn(set, 'fixture-b', 'light', 'elevation.layered').value).toEqual([
      { color: neutral950, offsetX: px(0), offsetY: px(8), blur: px(4), spread: px(0) },
      { color: accent, offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0), inset: true },
    ]);
    expect(tokenIn(set, 'fixture-b', 'light', 'gradient.brand').value).toEqual([
      { color: neutral50, position: 0 },
      { color: accent, position: 1.5 },
    ]);
  });

  it('type precedence is own $type, then alias target, then group', async () => {
    editJson(SCALE, (d) => {
      d.gap = {
        $type: 'dimension',
        $extensions: tier('semantic'),
        tint: { $value: '{palette.neutral.50}' },
        own: { $type: 'color', $value: srgb(0, 0, 0) },
        size: { $value: px(8) },
      };
    });
    const { set } = await loadTokenSource(root);
    const tint = tokenIn(set, 'fixture-a', 'light', 'gap.tint');
    expect([tint.type, tint.aliasOf]).toEqual(['color', 'palette.neutral.50']);
    expect(tint.value).toEqual(tokenIn(set, 'fixture-a', 'light', 'palette.neutral.50').value);
    expect(tokenIn(set, 'fixture-a', 'light', 'gap.own').type).toBe('color');
    expect(tokenIn(set, 'fixture-a', 'light', 'gap.size').type).toBe('dimension');
  });

  it('a literal token with no $type fails', async () => {
    editJson(SCALE, (d) => {
      d.misc = { $extensions: tier('semantic'), gap: { $value: px(8) } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([SCALE, 'misc.gap']);
    expect(e.message).toContain('$type');
  });

  describe('Review Focus 4', () => {
    it('a missing palette slot names token, alias and permutation', async () => {
      editJson(BRAND_B, (d) => {
        delete d.palette.accent['500'];
      });
      const e = await failure();
      expect(e.message).toContain('color.action.primary');
      expect(e.message).toContain('{palette.accent.500}');
      expect(e.message).toContain('fixture-b/light');
      expect(e.message).not.toContain('fixture-b/dark');
      expect([e.file, e.path, e.permutation]).toEqual([LIGHT, 'color.action.primary', { brand: 'fixture-b', appearance: 'light' }]);
    });

    it('an alias cycle lists the chain', async () => {
      editJson(SCALE, (d) => {
        d.a = { $type: 'dimension', $extensions: tier('semantic'), x: { $value: '{a.y}' }, y: { $value: '{a.x}' } };
      });
      const e = await failure();
      expect(e.message).toContain('a.x → a.y → a.x');
      expect([e.file, e.path]).toEqual([SCALE, 'a.x']);
      expect(e.permutation).toEqual({ brand: 'fixture-a', appearance: 'light' });
    });

    it('an indirect cycle, or one through a shadow color or a dashArray item, lists the chain', async () => {
      const cases: [(d: Json) => void, string][] = [
        [
          (d) => {
            d.a = { $type: 'dimension', $extensions: tier('semantic'), x: { $value: '{a.y}' }, y: { $value: '{a.z}' }, z: { $value: '{a.x}' } };
          },
          'a.x → a.y → a.z → a.x',
        ],
        [
          (d) => {
            d.loop = {
              $extensions: tier('semantic'),
              shadow: {
                $type: 'shadow',
                $value: { color: '{loop.tint}', offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) },
              },
              tint: { $value: '{loop.shadow}' },
            };
          },
          'loop.shadow → loop.tint → loop.shadow',
        ],
        [
          (d) => {
            d.loop = {
              $extensions: tier('semantic'),
              dash: { $value: '{loop.stroke}' },
              stroke: { $type: 'strokeStyle', $value: { dashArray: [px(1), '{loop.dash}'], lineCap: 'round' } },
            };
          },
          'loop.dash → loop.stroke → loop.dash',
        ],
      ];
      for (const [edit, chain] of cases) {
        editJson(SCALE, (d) => {
          delete d.a;
          delete d.loop;
          edit(d);
        });
        const e = await failure();
        expect(e.message).toContain(`alias cycle: ${chain}`);
        expect(e.file).toBe(SCALE);
      }
    });
  });

  describe('overridden declarations', () => {
    // A foundation declaration of color.text.default that both appearances replace, so it wins in no permutation.
    const shadowed = (decl: Json) =>
      editJson(SCALE, (d) => {
        d.color = { $type: 'color', $extensions: tier('semantic'), text: { default: decl } };
      });

    const ALL = PERMUTATIONS.map((p) => `${p.brand}/${p.appearance}`).join(', ');

    it('a declaration that wins in no permutation and whose reference fails in each is stale', async () => {
      shadowed({ $value: '{palette.missing}' });
      const e = await failure();
      // It fails in several permutations, so the error names them all and carries none.
      expect([e.file, e.path, e.permutation]).toEqual([SCALE, 'color.text.default', undefined]);
      expect(e.message).toContain('stale');
      expect(e.message).toContain(`${ALL}: {palette.missing} references palette.missing`);

      shadowed({ $value: '{palette.neutral}' });
      expect((await failure()).message).toContain(`${ALL}: {palette.neutral} names a group`);
    });

    it('a declaration that wins in no permutation and fails in each for different reasons names each', async () => {
      // Test inputs: palette.accent.500 exists only in fixture-a, and the appearances no longer reference it.
      shadowed({ $type: 'dimension', $value: '{palette.accent.500}' });
      editJson(BRAND_B, (d) => {
        delete d.palette.accent;
      });
      editJson(LIGHT, (d) => {
        d.color.action.primary = { $value: srgb(0.6, 0, 0) };
      });
      editJson(DARK, (d) => {
        d.color.action.primary = { $value: srgb(0.6, 0, 0) };
      });
      const e = await failure();
      expect([e.file, e.path, e.permutation]).toEqual([SCALE, 'color.text.default', undefined]);
      expect(e.message).toContain("fixture-a/light, fixture-a/dark: {palette.accent.500} references a color token, but this token's $type is dimension");
      expect(e.message).toContain('fixture-b/light, fixture-b/dark: {palette.accent.500} references palette.accent.500, which no source defines');
    });

    it('a declaration that wins in no permutation is fine when it resolves in one of them', async () => {
      const before = (await loadTokenSource(root)).set;
      // extra.tint exists only in the fixture-b/dark override (test input), so the shadowed alias resolves only there.
      shadowed({ $value: '{extra.tint}' });
      editJson(OVERRIDE, (d) => {
        d.extra = { $type: 'color', $extensions: tier('primitive'), tint: { $value: srgb(0.5, 0.5, 0.5) } };
      });
      const { set } = await loadTokenSource(root);
      expect(set.permutations.map((p) => p.tokens.get('color.text.default')!.aliasOf)).toEqual([
        'palette.neutral.950',
        'palette.neutral.50',
        'palette.neutral.950',
        'palette.neutral.50',
      ]);
      expect(set.permutations[0]!.tokens).toEqual(before.permutations[0]!.tokens);
    });

    it('a declaration replaced only in some permutations is resolved only where it wins', async () => {
      // Test inputs: fixture-b has no palette.accent.500, and an override supplies a literal in each fixture-b
      // permutation, so the appearances' {palette.accent.500} aliases lose there and win only in fixture-a.
      editJson(BRAND_B, (d) => {
        delete d.palette.accent;
      });
      editJson(RESOLVER_PATH, (d) => {
        d.modifiers['brand-appearance'].contexts['fixture-b.light'] = [{ $ref: 'overrides/fixture-b.light.tokens.json' }];
      });
      fs.writeFileSync(
        path.join(root, 'tokens/overrides/fixture-b.light.tokens.json'),
        `${JSON.stringify(
          {
            $description: 'Test input for izzy-ds tests. Not a real brand.',
            color: { $type: 'color', $extensions: tier('semantic'), action: { primary: { $value: srgb(0.6, 0, 0) } } },
          },
          null,
          2,
        )}\n`,
      );
      const { set } = await loadTokenSource(root);
      expect(componentsOf(tokenIn(set, 'fixture-b', 'light', 'color.action.primary'))).toEqual([0.6, 0, 0]);
      expect(componentsOf(tokenIn(set, 'fixture-b', 'dark', 'color.action.primary'))).toEqual([0.4, 0, 0]);
      expect(tokenIn(set, 'fixture-a', 'dark', 'color.action.primary').aliasOf).toBe('palette.accent.500');
    });

    it('a structural fault is an error in a declaration that loses somewhere', async () => {
      // The dark appearance's alias loses in fixture-b/dark but wins in fixture-a/dark, where it is checked.
      editJson(DARK, (d) => {
        d.color.action.primary = { $value: '{palette..accent}' };
      });
      const e = await failure();
      expect([e.file, e.path]).toEqual([DARK, 'color.action.primary']);
      expect(e.message).toContain('does not reference a token name');
    });

    it('a declaration that wins in no permutation still needs the right types and a valid value', async () => {
      shadowed({ $type: 'dimension', $value: '{palette.neutral.50}' });
      const e = await failure();
      expect([e.file, e.path, e.permutation]).toEqual([SCALE, 'color.text.default', undefined]);
      expect(e.message).toContain(`${ALL}: {palette.neutral.50} references a color token, but this token's $type is dimension`);

      shadowed({ $value: srgb(2, 0, 0) });
      const f = await failure();
      expect([f.file, f.path]).toEqual([SCALE, 'color.text.default']);
      expect(f.message).toContain('components[0]');

      editJson(SCALE, (d) => {
        delete d.color;
        d.stroke = {
          $type: 'strokeStyle',
          $extensions: tier('semantic'),
          dashed: { $value: { dashArray: ['{palette.neutral.50}'], lineCap: 'round' } },
        };
      });
      editJson(LIGHT, (d) => {
        d.stroke = { $type: 'strokeStyle', $extensions: tier('semantic'), dashed: { $value: 'dashed' } };
      });
      editJson(DARK, (d) => {
        d.stroke = { $type: 'strokeStyle', $extensions: tier('semantic'), dashed: { $value: 'dashed' } };
      });
      const g = await failure();
      expect([g.file, g.path]).toEqual([SCALE, 'stroke.dashed']);
      expect(g.message).toContain('dashArray[0]');
    });

    it('a valid declaration that wins in no permutation passes and is not output', async () => {
      const before = (await loadTokenSource(root)).set;
      shadowed({ $value: '{palette.neutral.50}' });
      const { set } = await loadTokenSource(root);
      expect(set).toEqual(before);
      expect(tokenIn(set, 'fixture-a', 'light', 'color.text.default').aliasOf).toBe('palette.neutral.950');
    });
  });

  it('a reference to a group fails', async () => {
    editJson(LIGHT, (d) => {
      d.color.text.default.$value = '{palette.neutral}';
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([LIGHT, 'color.text.default']);
    expect(e.message).toContain('{palette.neutral}');
    expect(e.message).toContain('group');
  });

  it('a token with its own $type dimension aliasing a colour token fails', async () => {
    editJson(SCALE, (d) => {
      d.bad = { $extensions: tier('semantic'), tint: { $type: 'dimension', $value: '{palette.neutral.50}' } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([SCALE, 'bad.tint']);
    expect(e.message).toContain('{palette.neutral.50}');
    expect(e.message).toContain('color');
    expect(e.message).toContain('dimension');
  });

  it('a composite property aliasing a token of the wrong type fails', async () => {
    editJson(COMPONENTS, (d) => {
      d.typography.body.$value.fontSize = '{palette.neutral.50}';
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([COMPONENTS, 'typography.body']);
    expect(e.message).toContain('fontSize');
    expect(e.message).toContain('color');
    expect(e.message).toContain('dimension');
  });

  it('a dashArray item aliasing a token of the wrong type fails', async () => {
    editJson(SCALE, (d) => {
      d.stroke = {
        $type: 'strokeStyle',
        $extensions: tier('semantic'),
        dashed: { $value: { dashArray: [px(2), '{palette.neutral.50}'], lineCap: 'round' } },
      };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([SCALE, 'stroke.dashed']);
    expect(e.message).toContain('dashArray[1]');
    expect(e.message).toContain('color');
    expect(e.message).toContain('dimension');
  });

  it('a malformed reference fails naming file and token', async () => {
    editJson(LIGHT, (d) => {
      d.color.text.default.$value = 'x {palette.neutral.950}';
    });
    const e = await failure();
    expect([e.file, e.path, e.permutation]).toEqual([LIGHT, 'color.text.default', undefined]);
    expect(e.message).toContain('uses braces but is not a reference');

    editJson(LIGHT, (d) => {
      d.color.text.default.$value = '{palette.neutral.950}';
    });
    editJson(COMPONENTS, (d) => {
      d.typography.body.$value.fontSize = '{font.size.3}}';
    });
    const f = await failure();
    expect([f.file, f.path]).toEqual([COMPONENTS, 'typography.body']);
    expect(f.message).toContain('fontSize');
  });

  it('a semantic token missing from some permutations fails', async () => {
    editJson(BRAND_B, (d) => {
      d.color = { $type: 'color', $extensions: tier('semantic'), 'brand-only': { $value: '{palette.neutral.50}' } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([BRAND_B, 'color.brand-only']);
    expect(e.message).toContain('fixture-a/light');
    expect(e.message).toContain('fixture-a/dark');
    expect(e.message).not.toContain('fixture-b/');
  });

  it('a component token missing from some permutations fails, and a primitive may be', async () => {
    editJson(BRAND_B, (d) => {
      d.palette.extra = { '1': { $value: srgb(0, 0, 0) } };
    });
    const { set } = await loadTokenSource(root);
    expect(tokenIn(set, 'fixture-b', 'light', 'palette.extra.1').tier).toBe('primitive');
    expect(set.permutations[0]!.tokens.has('palette.extra.1')).toBe(false);

    editJson(BRAND_B, (d) => {
      d.button = { $extensions: tier('component'), secondary: { background: { $type: 'color', $value: '{palette.neutral.50}' } } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([BRAND_B, 'button.secondary.background']);
    expect(e.message).toContain('fixture-a/light, fixture-a/dark');
  });

  it('a tier that differs between permutations fails', async () => {
    editJson(BRAND_B, (d) => {
      d.font.$extensions = tier('semantic');
    });
    const e = await failure();
    expect([e.file, e.path, e.permutation]).toEqual([BRAND_B, 'font.family.body', { brand: 'fixture-b', appearance: 'light' }]);
    expect(e.message).toContain('semantic');
    expect(e.message).toContain('primitive');
    expect(e.message).toContain('fixture-a/light');
    expect(e.message).toContain(BRAND_A);
  });

  it('a type that differs between permutations fails', async () => {
    editJson(BRAND_A, (d) => {
      d.palette.extra = { '1': { $value: srgb(0, 0, 0) } };
    });
    editJson(BRAND_B, (d) => {
      d.palette.extra = { '1': { $type: 'dimension', $value: px(1) } };
    });
    const e = await failure();
    expect([e.file, e.path, e.permutation]).toEqual([BRAND_B, 'palette.extra.1', { brand: 'fixture-b', appearance: 'light' }]);
    expect(e.message).toContain('dimension');
    expect(e.message).toContain('color');
    expect(e.message).toContain('fixture-a/light');
  });

  it('an untiered token fails', async () => {
    editJson(SCALE, (d) => {
      delete d.breakpoint.$extensions;
    });
    const e = await failure();
    expect([e.file, e.path, e.permutation]).toEqual([SCALE, 'breakpoint.md', undefined]);
    expect(e.message).toContain('tier');
  });

  it('a one-segment semantic token fails', async () => {
    editJson(SCALE, (d) => {
      d.unit = { $type: 'dimension', $value: px(4), $extensions: tier('primitive') };
    });
    expect(tokenIn((await loadTokenSource(root)).set, 'fixture-a', 'light', 'unit').tier).toBe('primitive');

    editJson(SCALE, (d) => {
      d.gutter = { $type: 'dimension', $value: px(8), $extensions: tier('semantic') };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([SCALE, 'gutter']);
    expect(e.message).toContain('two segments');

    editJson(SCALE, (d) => {
      d.gutter.$extensions = tier('component');
    });
    expect((await failure()).path).toBe('gutter');
  });

  it('a value invalid after resolution fails naming the permutation', async () => {
    editJson(OVERRIDE, (d) => {
      d.color.action.primary.$value.components = [1.5, 0, 0];
    });
    const e = await failure();
    expect([e.file, e.path, e.permutation]).toEqual([OVERRIDE, 'color.action.primary', { brand: 'fixture-b', appearance: 'dark' }]);
    expect(e.message).toContain('fixture-b/dark');
    expect(e.message).toContain('components[0]');
  });

  it('a name that is a token in one file and a group in another fails naming both files', async () => {
    editJson(SCALE, (d) => {
      d.color = { $type: 'color', $extensions: tier('semantic'), text: { $value: '{palette.neutral.950}' } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([SCALE, 'color.text']);
    expect(e.message).toContain(SCALE);
    expect(e.message).toContain(LIGHT);
  });

  it('a token in one brand and a group in another fails, though the two never merge', async () => {
    editJson(BRAND_A, (d) => {
      d.palette.x = { $value: srgb(0, 0, 0) };
    });
    editJson(BRAND_B, (d) => {
      d.palette.x = { y: { $value: srgb(0, 0, 0) } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([BRAND_A, 'palette.x']);
    expect(e.message).toContain(BRAND_B);
    expect(e.message).toContain('palette.x.y');
  });

  it('a token file that is not valid JSON fails naming the file', async () => {
    fs.writeFileSync(path.join(root, BRAND_B), '{ "palette": ');
    const e = await failure();
    expect(e.file).toBe(BRAND_B);
    expect(e.message).toContain('not valid JSON');
  });

  it('lists the resolver and every token file read, sorted', async () => {
    expect((await loadTokenSource(root)).files).toEqual([
      DARK,
      LIGHT,
      BRAND_A,
      BRAND_B,
      COMPONENTS,
      SCALE,
      RESOLVER_PATH,
      OVERRIDE,
    ]);
  });

  it('reads a file named by several contexts once', async () => {
    editJson(RESOLVER_PATH, (d) => {
      d.modifiers.appearance.contexts['dark-high-contrast'] = [{ $ref: 'appearance/dark.tokens.json' }];
    });
    const reads = vi.mocked(readTextSafe);
    reads.mockClear();
    const { set, files } = await loadTokenSource(root);
    // Every read is relative to the tokens dir: the resolver, then each token file.
    expect(reads.mock.calls.map(([dir, rel]) => [path.relative(root, dir), rel]).sort()).toEqual(
      [
        ['tokens', 'izzy-ds.resolver.json'],
        ...files.filter((f) => f !== RESOLVER_PATH).map((f) => ['tokens', f.slice('tokens/'.length)]),
      ].sort(),
    );
    expect(reads.mock.calls.filter(([, rel]) => rel === 'appearance/dark.tokens.json')).toHaveLength(1);
    expect(files).toHaveLength(8);
    expect(set.appearances).toEqual(['light', 'dark', 'dark-high-contrast']);
    expect(set.permutations).toHaveLength(6);
    expect(componentsOf(tokenIn(set, 'fixture-b', 'dark-high-contrast', 'color.action.primary'))).toEqual([0.6, 0, 0]);
    expect(componentsOf(tokenIn(set, 'fixture-b', 'dark-high-contrast', 'color.text.default'))).toEqual([1, 1, 0.8]);
  });

  it('each permutation’s Map iterates in code-point name order', async () => {
    const { set } = await loadTokenSource(root);
    const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    for (const p of set.permutations) {
      const names = [...p.tokens.keys()];
      expect(names).toEqual([...names].sort(byCodePoint));
      expect(names.indexOf('font.family.body')).toBeLessThan(names.indexOf('font.line-height.body'));
      expect(names.indexOf('font.line-height.body')).toBeLessThan(names.indexOf('font.size.3'));
    }
  });

  it('accepts inline token groups as sources', async () => {
    const original = (await loadTokenSource(root)).set;
    const inline = JSON.parse(fs.readFileSync(path.join(root, BRAND_A), 'utf8')) as Json;
    editJson(RESOLVER_PATH, (d) => {
      d.modifiers.brand.contexts['fixture-a'] = [inline];
    });
    const source = await loadTokenSource(root);
    expect(source.set).toEqual(original);
    expect(source.files).not.toContain(BRAND_A);

    editJson(RESOLVER_PATH, (d) => {
      d.modifiers.brand.contexts['fixture-a'][0].Palette = { $type: 'color', x: { $value: srgb(0, 0, 0) } };
    });
    const e = await failure();
    expect([e.file, e.path]).toEqual([RESOLVER_PATH, 'modifiers.brand.contexts.fixture-a[0]']);
    expect(e.message).toContain('Palette');
  });

  it('bounds alias chains at 64 references, whichever end resolves first', async () => {
    // `length` references: forward t0 → t1 → … → t<length>, backward t<length> → … → t0; the last is a literal.
    const chain = (length: number, forward: boolean): Json => {
      const group: Json = { $type: 'dimension', $extensions: tier('semantic') };
      for (let i = 0; i <= length; i++) {
        const end = forward ? i === length : i === 0;
        group[`t${i}`] = { $value: end ? px(1) : `{chain.t${forward ? i + 1 : i - 1}}` };
      }
      return group;
    };
    for (const forward of [true, false]) {
      editJson(SCALE, (d) => {
        d.chain = chain(64, forward);
      });
      const head = tokenIn((await loadTokenSource(root)).set, 'fixture-a', 'light', forward ? 'chain.t0' : 'chain.t64');
      expect(head.value).toEqual(px(1));

      editJson(SCALE, (d) => {
        d.chain = chain(65, forward);
      });
      const e = await failure();
      expect(e.path).toBe(forward ? 'chain.t0' : 'chain.t65');
      expect(e.message).toContain('alias chain');
      expect(e.message).toContain('64');
    }
  });

  it('refuses a 10,000-reference alias chain with a TokenSourceError, not a stack overflow', async () => {
    editJson(SCALE, (d) => {
      const group: Json = { $type: 'dimension', $extensions: tier('semantic') };
      for (let i = 0; i < 10_000; i++) group[`t${i}`] = { $value: `{chain.t${i + 1}}` };
      group['t10000'] = { $value: px(1) };
      d.chain = group;
    });
    const e = await failure();
    expect(e.message).toContain('alias chain');
  });

  it('builds every object with a null prototype, and shares none between tokens', async () => {
    const source = await loadTokenSource(root);
    const walk = (v: unknown, at: string): void => {
      if (v instanceof Map) for (const [k, x] of v) walk(x, `${at}.get(${k})`);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
      else if (typeof v === 'object' && v !== null) {
        expect(Object.getPrototypeOf(v), at).toBe(null);
        for (const k of Object.keys(v)) walk((v as Json)[k], `${at}.${k}`);
      }
    };
    walk(source, 'source');

    const { set } = source;
    const text = tokenIn(set, 'fixture-a', 'light', 'color.text.default');
    const palette = tokenIn(set, 'fixture-a', 'light', 'palette.neutral.950');
    expect(text.value).not.toBe(palette.value);
    expect(componentsOf(text)).not.toBe(componentsOf(palette));
    expect(tokenIn(set, 'fixture-a', 'dark', 'space.2').value).not.toBe(tokenIn(set, 'fixture-a', 'light', 'space.2').value);
    const fontFamily = (appearance: string) => (tokenIn(set, 'fixture-a', appearance, 'typography.body').value as Json).fontFamily;
    expect(fontFamily('light')).toEqual(fontFamily('dark'));
    expect(fontFamily('light')).not.toBe(fontFamily('dark'));
  });

  it('reads a consumer’s tokens from the home layout', async () => {
    const unmoved = await copyFixture('basic');
    roots.push(unmoved);
    const expected = (await loadTokenSource(unmoved)).set;

    fs.mkdirSync(path.join(root, '.izzy-ds/home'), { recursive: true });
    fs.renameSync(path.join(root, 'tokens'), path.join(root, '.izzy-ds/home/tokens'));
    const source = await loadTokenSource(root, '.izzy-ds/home/tokens');
    expect(source.files).toHaveLength(8);
    for (const f of source.files) expect(f.startsWith('.izzy-ds/home/tokens/'), f).toBe(true);
    expect(source.set).toEqual(expected);

    const config = await loadConfig(root);
    expect(await tokenSourceResolver(root, { ...config, role: 'consumer' })).toEqual(expected);
  });

  it('is listed in tokenResolvers', () => {
    expect(tokenResolvers).toContain(tokenSourceResolver);
  });
});
