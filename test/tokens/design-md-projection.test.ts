// Token names, values and project names in this suite are test inputs, not a real brand: the fixture under
// test/fixtures/tokens/basic (see test/helpers/tokens-fixture.ts) and the hand-built resolved sets below.
import fs from 'node:fs';
import { DtcgEmitterHandler, lint } from '@google/design.md/linter';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NameCollisionError } from '../../src/core/names.js';
import type { DtcgType } from '../../src/core/names.js';
import type { ResolvedSet, ResolvedToken } from '../../src/core/seams.js';
import { DesignMdError, renderFrontmatter } from '../../src/tokens/design-md/files.js';
import { plainNumber, projectDesignMd } from '../../src/tokens/design-md/projection.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
let fixture: ResolvedSet;
const meta = { name: 'Fixture System', description: 'Test input for izzy-ds tests. Not a real brand.' };

beforeAll(async () => {
  root = await copyFixture('basic');
  fixture = (await loadTokenSource(root, 'tokens')).set;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const FIXTURE_FRONTMATTER = {
  name: 'Fixture System',
  description: 'Test input for izzy-ds tests. Not a real brand.',
  colors: { 'action-primary': '#0066cc', 'surface-default': '#ffffff', 'text-default': '#333333', 'text-on-action': '#ffffff' },
  typography: { body: { fontFamily: 'system-ui, sans-serif', fontSize: '16px', fontWeight: 400, lineHeight: 1.5, letterSpacing: '0px' } },
  rounded: { control: '4px' },
  spacing: { 'inline-md': '12px' },
  components: { 'button-primary': { backgroundColor: '{colors.action-primary}', rounded: '{rounded.control}' } },
};

// ---------------------------------------------------------------------------------------------------------------
// Hand-built resolved sets (test inputs).

type Tier = ResolvedToken['tier'];
const px = (value: number) => ({ value, unit: 'px' });
const rem = (value: number) => ({ value, unit: 'rem' });
const ms = (value: number) => ({ value, unit: 'ms' });
const srgb = (r: number, g: number, b: number, alpha?: number) => ({
  colorSpace: 'srgb',
  components: [r, g, b],
  ...(alpha === undefined ? {} : { alpha }),
});
const BODY = { fontFamily: ['system-ui', 'sans-serif'], fontSize: px(16), fontWeight: 400, letterSpacing: px(0), lineHeight: 1.5 };

function tok(name: string, type: DtcgType, tier: Tier, value: unknown, aliasOf?: string): ResolvedToken {
  return { name, type, tier, value, ...(aliasOf === undefined ? {} : { aliasOf }) };
}

/** A set whose permutations are given as `'<brand>/<appearance>'` → tokens; the first one is the default. */
function setOf(perms: Record<string, ResolvedToken[]>): ResolvedSet {
  const inputs = Object.keys(perms).map((k) => {
    const [brand, appearance] = k.split('/') as [string, string];
    return { brand, appearance };
  });
  return {
    brands: [...new Set(inputs.map((p) => p.brand))].sort(),
    appearances: [...new Set(inputs.map((p) => p.appearance))],
    defaultPermutation: inputs[0]!,
    permutations: inputs.map((input) => ({
      input,
      tokens: new Map(perms[`${input.brand}/${input.appearance}`]!.map((t) => [t.name, t])),
    })),
  };
}
const oneSet = (tokens: ResolvedToken[]) => setOf({ 'fixture-a/light': tokens });
const edge = { name: 'Edge cases' };

// ---------------------------------------------------------------------------------------------------------------

describe('projectDesignMd on the fixture', () => {
  it("projects the fixture's default brand in light", () => {
    const { frontmatter } = projectDesignMd(fixture, meta);
    expect(frontmatter).toEqual(FIXTURE_FRONTMATTER);
    // The fixed schema key order Task 8 writes.
    expect(Object.keys(frontmatter)).toEqual(['name', 'description', 'colors', 'typography', 'rounded', 'spacing', 'components']);
    expect(Object.keys(frontmatter.typography.body!)).toEqual(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing']);
  });

  it('fills the sidecar extensions', () => {
    const { extensions } = projectDesignMd(fixture, meta);
    expect(Object.keys(extensions)).toEqual(['colorMeta', 'shadows', 'motion', 'breakpoints', 'nameMap', 'notProjected', 'permutations']);
    expect(extensions.colorMeta).toEqual({});
    expect(extensions.shadows).toEqual([{ name: 'raised', value: '0px 2px 4px 0px #333333' }]);
    expect(extensions.motion).toEqual([{ name: 'duration-fast', value: '150ms' }]);
    expect(extensions.breakpoints).toEqual([{ name: 'md', value: '768px' }]);
    expect(extensions.notProjected).toEqual([{ name: 'button.primary.focus-ring', reason: 'component-property-not-projected' }]);
    expect(extensions.nameMap['color.text.default']).toBe('colors.text-default');
    expect(Object.keys(extensions.nameMap)).toHaveLength(12);
    expect(extensions.nameMap).toEqual({
      'breakpoint.md': 'extensions.breakpoints.md',
      'button.primary.background': 'components.button-primary.backgroundColor',
      'button.primary.radius': 'components.button-primary.rounded',
      'color.action.primary': 'colors.action-primary',
      'color.surface.default': 'colors.surface-default',
      'color.text.default': 'colors.text-default',
      'color.text.on-action': 'colors.text-on-action',
      'motion.duration.fast': 'extensions.motion.duration-fast',
      'radius.control': 'rounded.control',
      'shadow.raised': 'extensions.shadows.raised',
      'space.inline.md': 'spacing.inline-md',
      'typography.body': 'typography.body',
    });
  });

  it('lists only differing values per permutation', () => {
    const { permutations } = projectDesignMd(fixture, meta).extensions;
    // Sorted by brand, then appearance; the projected fixture-a/light is not listed.
    expect(permutations.map((p) => `${p.brand}/${p.appearance}`)).toEqual(['fixture-a/dark', 'fixture-b/dark', 'fixture-b/light']);
    expect(permutations[0]!.values).toEqual({ 'color.surface.default': '#333333', 'color.text.default': '#ffffff' });
    expect(permutations[1]!.values).toEqual({
      'color.action.primary': '#660000',
      'color.surface.default': '#000033',
      'color.text.default': '#ffffcc',
      'color.text.on-action': '#ffffcc',
      'shadow.raised': '0px 2px 4px 0px #000033',
      'typography.body': { fontFamily: 'serif', fontSize: '16px', fontWeight: 400, lineHeight: 1.5, letterSpacing: '0px' },
    });
    expect(Object.keys(permutations[1]!.values)).toEqual(Object.keys(permutations[1]!.values).sort());
  });

  it('projects light even when the default appearance is dark', () => {
    const darkDefault: ResolvedSet = { ...fixture, defaultPermutation: { brand: 'fixture-a', appearance: 'dark' } };
    const { frontmatter, extensions } = projectDesignMd(darkDefault, meta);
    expect(frontmatter).toEqual(FIXTURE_FRONTMATTER);
    const listed = extensions.permutations.map((p) => `${p.brand}/${p.appearance}`);
    expect(listed).toContain('fixture-a/dark');
    expect(listed).not.toContain('fixture-a/light');
  });
});

describe('projectDesignMd on hand-built sets', () => {
  it('projects the default appearance when there is no light', () => {
    const set = setOf({ 'fixture-a/dark': [tok('color.text.default', 'color', 'semantic', srgb(1, 1, 1))] });
    const { frontmatter, extensions } = projectDesignMd(set, edge);
    expect(frontmatter.colors['text-default']).toBe('#ffffff');
    expect(extensions.permutations).toEqual([]);
  });

  it('omits description when meta has none', () => {
    const { frontmatter } = projectDesignMd(oneSet([]), edge);
    expect(Object.keys(frontmatter)).toEqual(['name', 'colors', 'typography', 'rounded', 'spacing', 'components']);
    expect(frontmatter).toEqual({ name: 'Edge cases', colors: {}, typography: {}, rounded: {}, spacing: {}, components: {} });
  });

  it('gives an oklch colour colorMeta.canonical, and an srgb colour none', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([
        tok('color.accent.default', 'color', 'semantic', { colorSpace: 'oklch', components: [0.6, 0.15, 250] }),
        tok('color.text.default', 'color', 'semantic', srgb(0.2, 0.2, 0.2)),
      ]),
      edge,
    );
    expect(frontmatter.colors).toEqual({ 'accent-default': '#2784d5', 'text-default': '#333333' });
    expect(extensions.colorMeta).toEqual({ 'accent-default': { canonical: 'oklch(60% 0.15 250)' } });
  });

  it('lists a semantic fontWeight token as type-not-projected', () => {
    const { extensions } = projectDesignMd(oneSet([tok('font-weight.strong', 'fontWeight', 'semantic', 700)]), edge);
    expect(extensions.notProjected).toEqual([{ name: 'font-weight.strong', reason: 'type-not-projected' }]);
    expect(extensions.nameMap).toEqual({});
  });

  it('lists every other semantic token as type-not-projected, and skips primitives', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([
        tok('border.control', 'border', 'semantic', { color: srgb(0, 0, 0), width: px(1), style: 'solid' }),
        tok('opacity.disabled', 'number', 'semantic', 0.4),
        tok('size.target.web', 'dimension', 'semantic', px(24)),
        tok('space.2', 'dimension', 'primitive', px(8)),
        tok('palette.neutral.950', 'color', 'primitive', srgb(0.2, 0.2, 0.2)),
      ]),
      edge,
    );
    expect(extensions.notProjected).toEqual([
      { name: 'border.control', reason: 'type-not-projected' },
      { name: 'opacity.disabled', reason: 'type-not-projected' },
      { name: 'size.target.web', reason: 'type-not-projected' },
    ]);
    expect(frontmatter.colors).toEqual({});
    expect(frontmatter.spacing).toEqual({});
    expect(extensions.nameMap).toEqual({});
  });

  it('projects a component padding that aliases a primitive as the literal', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([tok('button.primary.padding', 'dimension', 'component', px(8), 'space.2'), tok('space.2', 'dimension', 'primitive', px(8))]),
      edge,
    );
    expect(frontmatter.components).toEqual({ 'button-primary': { padding: '8px' } });
    expect(extensions.nameMap).toEqual({ 'button.primary.padding': 'components.button-primary.padding' });
  });

  it('references a projected token only in the matching section', () => {
    const { frontmatter } = projectDesignMd(
      oneSet([
        tok('badge.height', 'dimension', 'component', px(4), 'radius.control'), // rounded, not spacing: a literal
        tok('badge.padding', 'dimension', 'component', px(12), 'space.inline.md'),
        tok('badge.rounded', 'dimension', 'component', px(4), 'radius.control'),
        tok('badge.size', 'dimension', 'component', rem(1.5)),
        tok('badge.width', 'dimension', 'component', px(4), 'badge.height'), // a component token: a literal
        tok('radius.control', 'dimension', 'semantic', px(4)),
        tok('space.inline.md', 'dimension', 'semantic', px(12)),
      ]),
      edge,
    );
    expect(frontmatter.components).toEqual({
      badge: { height: '4px', padding: '{spacing.inline-md}', rounded: '{rounded.control}', size: '1.5rem', width: '4px' },
    });
    expect(frontmatter.rounded).toEqual({ control: '4px' });
    expect(frontmatter.spacing).toEqual({ 'inline-md': '12px' });
  });

  it('maps each component colour prop name, as a reference or a literal hex', () => {
    const { frontmatter } = projectDesignMd(
      oneSet([
        tok('chip.background-color', 'color', 'component', srgb(1, 1, 1), 'color.surface.default'),
        tok('chip.text-color', 'color', 'component', srgb(0.2, 0.2, 0.2)),
        tok('color.surface.default', 'color', 'semantic', srgb(1, 1, 1)),
        tok('link.foreground', 'color', 'component', srgb(0, 0.4, 0.8), 'palette.accent.500'),
        tok('palette.accent.500', 'color', 'primitive', srgb(0, 0.4, 0.8)),
        tok('tag.background', 'color', 'component', srgb(0, 0, 0, 0.5)),
        tok('tag.text', 'color', 'component', srgb(1, 1, 1), 'color.surface.default'),
      ]),
      edge,
    );
    expect(frontmatter.components).toEqual({
      chip: { backgroundColor: '{colors.surface-default}', textColor: '#333333' },
      link: { textColor: '#0066cc' },
      tag: { backgroundColor: '#00000080', textColor: '{colors.surface-default}' },
    });
  });

  it('projects a component typography that aliases typography.body as a reference', () => {
    const { frontmatter } = projectDesignMd(
      oneSet([
        tok('button.primary.typography', 'typography', 'component', BODY, 'typography.body'),
        tok('typography.body', 'typography', 'semantic', BODY),
      ]),
      edge,
    );
    expect(frontmatter.components).toEqual({ 'button-primary': { typography: '{typography.body}' } });
  });

  it('lists unmappable component tokens as component-property-not-projected', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([
        tok('badge.background', 'dimension', 'component', px(4)), // a colour prop of the wrong type
        tok('button.primary.border', 'color', 'component', srgb(0, 0, 0)), // not one of the 8 props
        tok('button.primary.typography', 'typography', 'component', BODY), // no projected reference
        tok('card.padding', 'color', 'component', srgb(0, 0, 0)), // a dimension prop of the wrong type
      ]),
      edge,
    );
    expect(extensions.notProjected).toEqual([
      { name: 'badge.background', reason: 'component-property-not-projected' },
      { name: 'button.primary.border', reason: 'component-property-not-projected' },
      { name: 'button.primary.typography', reason: 'component-property-not-projected' },
      { name: 'card.padding', reason: 'component-property-not-projected' },
    ]);
    expect(frontmatter.components).toEqual({});
    expect(extensions.nameMap).toEqual({});
  });

  it("projects typography fontWeight 'bold' as 700 and a single fontFamily as is", () => {
    const { frontmatter } = projectDesignMd(
      oneSet([
        tok('typography.label', 'typography', 'semantic', {
          fontFamily: 'Inter',
          fontSize: rem(0.875),
          fontWeight: 'bold',
          letterSpacing: { value: 0.02, unit: 'rem' },
          lineHeight: 1.2,
        }),
      ]),
      edge,
    );
    expect(frontmatter.typography).toEqual({
      label: { fontFamily: 'Inter', fontSize: '0.875rem', fontWeight: 700, lineHeight: 1.2, letterSpacing: '0.02rem' },
    });
  });

  it('formats shadows, motion and breakpoints', () => {
    const easing = [0.4, 0, 0.2, 1];
    const { extensions } = projectDesignMd(
      oneSet([
        tok('motion.transition.fade', 'transition', 'semantic', { duration: ms(200), delay: ms(0), timingFunction: easing }),
        tok('motion.easing.standard', 'cubicBezier', 'semantic', easing),
        tok('motion.duration.slow', 'duration', 'semantic', { value: 0.3, unit: 's' }),
        tok('breakpoint.lg', 'dimension', 'semantic', rem(64)),
        tok('shadow.overlay', 'shadow', 'semantic', [
          { color: srgb(0, 0, 0, 0.5), offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0), inset: true },
          { color: srgb(0.2, 0.2, 0.2), offsetX: px(0), offsetY: px(4), blur: px(8), spread: px(-2), inset: false },
        ]),
      ]),
      edge,
    );
    expect(extensions.shadows).toEqual([{ name: 'overlay', value: 'inset 0px 1px 2px 0px #00000080, 0px 4px 8px -2px #333333' }]);
    expect(extensions.motion).toEqual([
      { name: 'duration-slow', value: '0.3s' },
      { name: 'easing-standard', value: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { name: 'transition-fade', value: '200ms cubic-bezier(0.4, 0, 0.2, 1) 0ms' },
    ]);
    expect(extensions.breakpoints).toEqual([{ name: 'lg', value: '64rem' }]);
    expect(extensions.nameMap).toEqual({
      'breakpoint.lg': 'extensions.breakpoints.lg',
      'motion.duration.slow': 'extensions.motion.duration-slow',
      'motion.easing.standard': 'extensions.motion.easing-standard',
      'motion.transition.fade': 'extensions.motion.transition-fade',
      'shadow.overlay': 'extensions.shadows.overlay',
    });
  });

  it('sorts every map by key and every list by name, whatever the input order', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([
        tok('space.b', 'dimension', 'semantic', px(2)),
        tok('color.ab', 'color', 'semantic', srgb(0, 0, 0)),
        tok('color.a0', 'color', 'semantic', srgb(0, 0, 0)),
        tok('color.a-b', 'color', 'semantic', srgb(0, 0, 0)),
        tok('card.width', 'dimension', 'component', px(1)),
        tok('card.background', 'color', 'component', srgb(0, 0, 0)),
        tok('space.a', 'dimension', 'semantic', px(1)),
        tok('opacity.z', 'number', 'semantic', 1),
        tok('opacity.a', 'number', 'semantic', 0),
      ]),
      edge,
    );
    // Code-point order: '-' (U+002D) < '0' (U+0030) < 'b' (U+0062).
    expect(Object.keys(frontmatter.colors)).toEqual(['a-b', 'a0', 'ab']);
    expect(Object.keys(frontmatter.spacing)).toEqual(['a', 'b']);
    expect(Object.keys(frontmatter.components.card!)).toEqual(['backgroundColor', 'width']);
    expect(Object.keys(extensions.nameMap)).toEqual([...Object.keys(extensions.nameMap)].sort());
    expect(extensions.notProjected.map((n) => n.name)).toEqual(['opacity.a', 'opacity.z']);
  });

  it('lists a semantic space.* or radius.* token that is not a dimension as type-not-projected', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([tok('radius.scale', 'number', 'semantic', 1.5), tok('space.ratio', 'number', 'semantic', 2)]),
      edge,
    );
    expect(extensions.notProjected).toEqual([
      { name: 'radius.scale', reason: 'type-not-projected' },
      { name: 'space.ratio', reason: 'type-not-projected' },
    ]);
    expect(frontmatter.rounded).toEqual({});
    expect(frontmatter.spacing).toEqual({});
  });

  it('lists a component typography as the plain object where it has no projected reference', () => {
    const typography = (aliasOf?: string) => tok('button.primary.typography', 'typography', 'component', BODY, aliasOf);
    const body = tok('typography.body', 'typography', 'semantic', BODY);
    const { frontmatter, extensions } = projectDesignMd(
      setOf({ 'fixture-a/light': [typography('typography.body'), body], 'fixture-a/dark': [typography(), body] }),
      edge,
    );
    expect(frontmatter.components).toEqual({ 'button-primary': { typography: '{typography.body}' } });
    expect(extensions.permutations).toEqual([
      {
        brand: 'fixture-a',
        appearance: 'dark',
        values: {
          'button.primary.typography': {
            fontFamily: 'system-ui, sans-serif',
            fontSize: '16px',
            fontWeight: 400,
            lineHeight: 1.5,
            letterSpacing: '0px',
          },
        },
      },
    ]);
  });

  it('omits a permutation with no differences', () => {
    const tokens = [tok('color.text.default', 'color', 'semantic', srgb(0.2, 0.2, 0.2))];
    const { extensions } = projectDesignMd(setOf({ 'fixture-a/light': tokens, 'fixture-a/dark': tokens }), edge);
    expect(extensions.permutations).toEqual([]);
  });
});

// JavaScript writes a number below 1e-6 or from 1e21 up with an exponent ("1e-7"). @google/design.md 0.4.0 reads a
// dimension like "1e-7px" as no value at all, so every number in DESIGN.md is a plain decimal.
describe('numbers in DESIGN.md', () => {
  // test inputs: values whose shortest JavaScript form has an exponent, and ones whose form has none
  const cases: [number, string][] = [
    [1e-7, '0.0000001'],
    [1.5e-7, '0.00000015'],
    [-2.5e-8, '-0.000000025'],
    [1e21, '1000000000000000000000'],
    [1.2345e25, '12345000000000000000000000'],
    [-1e21, '-1000000000000000000000'],
    [123.45, '123.45'],
    [0.000001, '0.000001'],
    [0, '0'],
    [-0, '0'],
    [5e-324, `0.${'0'.repeat(323)}5`],
    [1.7976931348623157e308, `17976931348623157${'0'.repeat(292)}`],
  ];

  it('plainNumber writes full precision with no exponent and no trailing zeros', () => {
    for (const [n, text] of cases) {
      expect(plainNumber(n), String(n)).toBe(text);
      expect(Number(plainNumber(n)), String(n)).toBe(n === 0 ? 0 : n);
    }
  });

  it('plainNumber refuses a number that is not finite', () => {
    for (const n of [Number.NaN, Number.POSITIVE_INFINITY]) expect(() => plainNumber(n)).toThrow();
  });

  it('round-trips exponent-sized dimensions, lineHeight and letterSpacing through @google/design.md lint', () => {
    const { frontmatter } = projectDesignMd(
      oneSet([
        tok('space.hairline', 'dimension', 'semantic', px(1e-7)),
        tok('space.huge', 'dimension', 'semantic', px(1e21)),
        tok('radius.pill', 'dimension', 'semantic', px(1.2345e25)),
        tok('typography.tiny', 'typography', 'semantic', { ...BODY, fontSize: px(1.5e-7), lineHeight: 1e-7, letterSpacing: px(-2.5e-8) }),
      ]),
      edge,
    );
    const text = renderFrontmatter(frontmatter);
    expect(text).not.toMatch(/\d[eE][+-]?\d/);
    const report = lint(text);
    expect(report.summary.errors).toBe(0);
    const out = new DtcgEmitterHandler().execute(report.designSystem);
    expect(out.success).toBe(true);
    const data = (out as unknown as { data: Record<string, Record<string, { $value: unknown }>> }).data;
    expect(data.spacing?.hairline?.$value).toEqual({ value: 1e-7, unit: 'px' });
    expect(data.spacing?.huge?.$value).toEqual({ value: 1e21, unit: 'px' });
    expect(data.rounded?.pill?.$value).toEqual({ value: 1.2345e25, unit: 'px' });
    expect(data.typography?.tiny?.$value).toMatchObject({
      fontSize: { value: 1.5e-7, unit: 'px' },
      lineHeight: 1e-7,
      letterSpacing: { value: -2.5e-8, unit: 'px' },
    });
  });
});

// @google/design.md 0.4.0 parses a dimension string of at most 64 characters (dist/linter/index.js:20925, checked at
// :20929); a longer one is dropped without a lint error. The projection refuses it instead, so it never reaches a file.
describe('dimension length in DESIGN.md', () => {
  // test inputs: 1e-60 renders as "0." + 59 zeros + "1px" (64 characters), 1e-61 as 65
  const AT_LIMIT = 1e-60;
  const OVER = 1e-61;
  const dim = (value: number) => ({ value, unit: 'px' });
  const readJson = (r: string, rel: string) => JSON.parse(fs.readFileSync(`${r}/${rel}`, 'utf8')) as Record<string, any>;
  const writeJson = (r: string, rel: string, v: unknown) => fs.writeFileSync(`${r}/${rel}`, `${JSON.stringify(v, null, 2)}\n`);
  const SEMANTIC = { 'agency.izzy.ds': { tier: 'semantic' } };
  const typographyWith = (over: Record<string, unknown>) => ({
    $value: {
      fontFamily: '{font.family.body}',
      fontSize: '{font.size.3}',
      fontWeight: '{font.weight.regular}',
      letterSpacing: { value: 0, unit: 'px' },
      lineHeight: '{font.line-height.body}',
      ...over,
    },
  });
  // Each kind of projected dimension: the token it adds to a fixture copy, and where DESIGN.md shows it.
  const kinds: { kind: string; token: string; add: (r: string, v: number) => void; emitted?: (data: any) => unknown }[] = [
    {
      kind: 'spacing',
      token: 'space.edge.tiny',
      add: (r, v) => {
        const doc = readJson(r, 'tokens/foundation/scale.tokens.json');
        doc.space.edge = { $extensions: SEMANTIC, tiny: { $value: dim(v) } };
        writeJson(r, 'tokens/foundation/scale.tokens.json', doc);
      },
      emitted: (data) => data.spacing?.['edge-tiny']?.$value,
    },
    {
      kind: 'rounded',
      token: 'radius.edge',
      add: (r, v) => {
        const doc = readJson(r, 'tokens/foundation/scale.tokens.json');
        doc.radius.edge = { $value: dim(v), $extensions: SEMANTIC };
        writeJson(r, 'tokens/foundation/scale.tokens.json', doc);
      },
      emitted: (data) => data.rounded?.edge?.$value,
    },
    {
      kind: 'typography fontSize',
      token: 'typography.tiny',
      add: (r, v) => {
        const doc = readJson(r, 'tokens/foundation/components.tokens.json');
        doc.typography.tiny = typographyWith({ fontSize: dim(v) });
        writeJson(r, 'tokens/foundation/components.tokens.json', doc);
      },
      emitted: (data) => data.typography?.tiny?.$value?.fontSize,
    },
    {
      kind: 'typography letterSpacing',
      token: 'typography.tiny',
      add: (r, v) => {
        const doc = readJson(r, 'tokens/foundation/components.tokens.json');
        doc.typography.tiny = typographyWith({ letterSpacing: dim(v) });
        writeJson(r, 'tokens/foundation/components.tokens.json', doc);
      },
      emitted: (data) => data.typography?.tiny?.$value?.letterSpacing,
    },
    {
      kind: 'component dimension',
      token: 'button.primary.padding',
      add: (r, v) => {
        const doc = readJson(r, 'tokens/foundation/components.tokens.json');
        doc.button.primary.padding = { $type: 'dimension', $value: dim(v) };
        writeJson(r, 'tokens/foundation/components.tokens.json', doc);
      },
    },
  ];
  const copies: string[] = [];
  afterAll(() => {
    for (const c of copies) fs.rmSync(c, { recursive: true, force: true });
  });
  async function sourceWith(add: (r: string, v: number) => void, v: number) {
    const copy = await copyFixture('basic');
    copies.push(copy);
    add(copy, v);
    return loadTokenSource(copy, 'tokens'); // the validator: the value is a valid DTCG dimension
  }

  for (const { kind, token, add, emitted } of kinds) {
    it(`${kind}: 64 characters reach the DTCG emitter`, async () => {
      const source = await sourceWith(add, AT_LIMIT);
      const text = renderFrontmatter(projectDesignMd(source.set, source).frontmatter);
      const rendered = `0.${'0'.repeat(59)}1px`;
      expect(rendered).toHaveLength(64);
      expect(text).toContain(`"${rendered}"`);
      const report = lint(text);
      expect(report.summary.errors).toBe(0);
      const out = new DtcgEmitterHandler().execute(report.designSystem);
      expect(out.success).toBe(true);
      if (emitted) expect(emitted((out as unknown as { data: unknown }).data)).toEqual({ value: AT_LIMIT, unit: 'px' });
    });

    it(`${kind}: 65 characters are refused`, async () => {
      const source = await sourceWith(add, OVER);
      const err = (() => {
        try {
          projectDesignMd(source.set, source);
        } catch (e) {
          return e;
        }
        throw new Error('did not throw');
      })();
      expect(err).toBeInstanceOf(DesignMdError);
      expect((err as Error).message).toBe(
        `token ${token} renders as a 65-character dimension; DESIGN.md readers accept at most 64 \u2014 use a value with fewer digits`,
      );
    });
  }
});

describe('collisions count only within one DESIGN.md section', () => {
  const collision = (set: ResolvedSet): NameCollisionError => {
    try {
      projectDesignMd(set, edge);
    } catch (err) {
      expect(err).toBeInstanceOf(NameCollisionError);
      return err as NameCollisionError;
    }
    throw new Error('projectDesignMd returned instead of throwing');
  };

  it('two colours named colors.text-default throw', () => {
    const err = collision(
      oneSet([
        tok('focus.text.default', 'color', 'semantic', srgb(0, 0, 0)),
        tok('color.text.default', 'color', 'semantic', srgb(0, 0, 0)),
      ]),
    );
    expect(err.platform).toBe('design-md');
    expect(err.names).toEqual(['color.text.default', 'focus.text.default']);
  });

  it('a typography and a non-projected dimension of the same name do not', () => {
    const { frontmatter, extensions } = projectDesignMd(
      oneSet([
        tok('typography.label', 'typography', 'semantic', BODY),
        tok('letter-spacing.label', 'dimension', 'semantic', px(1)),
      ]),
      edge,
    );
    expect(Object.keys(frontmatter.typography)).toEqual(['label']);
    expect(extensions.notProjected).toEqual([{ name: 'letter-spacing.label', reason: 'type-not-projected' }]);
  });

  it('two component tokens on components.button-primary.backgroundColor throw', () => {
    const err = collision(
      oneSet([
        tok('button.primary.background-color', 'color', 'component', srgb(0, 0, 0)),
        tok('button.primary.background', 'color', 'component', srgb(0, 0, 0)),
      ]),
    );
    expect(err.platform).toBe('design-md');
    expect(err.names).toEqual(['button.primary.background', 'button.primary.background-color']);
  });

  it('two shadows named raised throw', () => {
    const layer = { color: srgb(0, 0, 0), offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) };
    const err = collision(oneSet([tok('shadow.raised', 'shadow', 'semantic', layer), tok('elevation.raised', 'shadow', 'semantic', layer)]));
    expect(err.platform).toBe('design-md');
    expect(err.names).toEqual(['elevation.raised', 'shadow.raised']);
  });

  it('two motion tokens named duration-fast throw', () => {
    const err = collision(
      oneSet([
        tok('transition.duration-fast', 'transition', 'semantic', { duration: ms(150), delay: ms(0), timingFunction: [0, 0, 1, 1] }),
        tok('motion.duration.fast', 'duration', 'semantic', ms(150)),
      ]),
    );
    expect(err.platform).toBe('design-md');
    expect(err.names).toEqual(['motion.duration.fast', 'transition.duration-fast']);
  });

  it('two breakpoints named a-b throw', () => {
    const err = collision(oneSet([tok('breakpoint.a.b', 'dimension', 'semantic', px(1)), tok('breakpoint.a-b', 'dimension', 'semantic', px(2))]));
    expect(err.platform).toBe('design-md');
    expect(err.names).toEqual(['breakpoint.a-b', 'breakpoint.a.b']);
  });

  it('the same name in two different extensions lists does not throw', () => {
    const layer = { color: srgb(0, 0, 0), offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) };
    const { extensions } = projectDesignMd(
      oneSet([tok('shadow.md', 'shadow', 'semantic', layer), tok('breakpoint.md', 'dimension', 'semantic', px(768)), tok('motion.md', 'duration', 'semantic', ms(1))]),
      edge,
    );
    expect(extensions.shadows.map((s) => s.name)).toEqual(['md']);
    expect(extensions.breakpoints.map((s) => s.name)).toEqual(['md']);
    expect(extensions.motion.map((s) => s.name)).toEqual(['md']);
  });
});
