// Plan 6 Task 3: the theme model, DsTheme.kt, the theme bridge and the constant objects.
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../../src/core/config.js';
import { kotlinString } from '../../../src/core/escape.js';
import { NameCollisionError } from '../../../src/core/names.js';
import { ANDROID_DIST, androidOutputOptionsSchema, type AndroidOutputOptions } from '../../../src/adapters/android/options.js';
import { buildAndroidModel, permKey } from '../../../src/adapters/android/tokens/model.js';
import { renderThemeBridgeKt, renderThemeKt } from '../../../src/adapters/android/tokens/render-theme.js';
import { constantObjectFiles, permutationLiterals } from '../../../src/adapters/android/tokens/sd.js';
import { TokenValueError } from '../../../src/adapters/android/tokens/transforms.js';
import type { ResolvedSet } from '../../../src/core/seams.js';
import { fixtureSet, px, tok, type FixtureOptions } from './fixtures.js';

const PREFIX = 'ds';
const options = (over: Record<string, unknown> = {}): AndroidOutputOptions => androidOutputOptionsSchema.parse(over);

async function modelOf(set: ResolvedSet, opts = options()) {
  return buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
}
async function themeOf(fixture: FixtureOptions = {}, opts = options()) {
  const set = fixtureSet(fixture);
  const model = await modelOf(set, opts);
  return { set, model, kt: renderThemeKt(model) };
}
const caught = async (f: () => unknown): Promise<unknown> => {
  try {
    await f();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
};

describe('the theme model', () => {
  it('themes colour groups, keeps invariant groups constant', async () => {
    const { model } = await themeOf();
    expect(model.themed.map((g) => g.object)).toEqual(['DsColor']);
    expect(model.constants.map((g) => g.object)).toEqual(['DsRadius', 'DsSpace']);
    expect(model.brands).toEqual(['izzy', 'beta']);
    expect(model.appearances).toEqual(['dark', 'light', 'high-contrast']);
    expect(model.defaultBrand).toBe('izzy');
    expect(model.values.map((v) => permKey(v))).toEqual([
      'izzy|dark', 'izzy|light', 'izzy|high-contrast', 'beta|dark', 'beta|light', 'beta|high-contrast',
    ]);
    expect(model.fontFamilies).toEqual([]);
  });

  it('a dimension that differs between permutations makes its group themed', async () => {
    const { model } = await themeOf({ radius: (p) => (p.brand === 'beta' ? 8 : 4) }); // test input
    expect(model.themed.map((g) => g.object)).toEqual(['DsColor', 'DsRadius']);
    expect(model.constants.map((g) => g.object)).toEqual(['DsSpace']);
  });

  it('primitives never appear', async () => {
    const { model, kt } = await themeOf();
    const props = [...model.themed, ...model.constants].flatMap((g) => g.tokens.map((t) => t.name));
    expect(props).not.toContain('color.amber.400');
    expect(kt).not.toContain('amber');
    for (const v of model.values) expect(v.literals.has('color.amber.400')).toBe(false);
  });

  it('digit-leading names take the group prefix', async () => {
    const set = fixtureSet();
    const { model } = await themeOf();
    const prop = (object: string, name: string) => model.constants.find((g) => g.object === object)!.tokens.find((t) => t.name === name)!.property;
    expect(prop('DsSpace', 'space.2xl')).toBe('space2xl');
    expect(prop('DsRadius', 'radius.2xl')).toBe('radius2xl');
    const files = await constantObjectFiles(set, model, options(), PREFIX);
    const text = (name: string) => String(files.find((f) => f.path.endsWith(`/${name}.kt`))!.contents);
    expect(text('DsSpace')).toContain('val space2xl = 24.dp');
    expect(text('DsRadius')).toContain('val radius2xl = 16.dp');
  });

  it('colliding names are a NameCollisionError', async () => {
    const set = fixtureSet({ extra: () => [tok('color.text-default', 'color', { colorSpace: 'srgb', components: [0, 0, 0] })] }); // test input
    const fromLiterals = await caught(() => permutationLiterals(set, options(), PREFIX));
    expect(fromLiterals).toBeInstanceOf(NameCollisionError);
    expect([...(fromLiterals as NameCollisionError).names].sort()).toEqual(['color.text-default', 'color.text.default']);
    const fromModel = await caught(() => buildAndroidModel(set, new Map(), options(), PREFIX));
    expect(fromModel).toBeInstanceOf(NameCollisionError);
    expect([...(fromModel as NameCollisionError).names].sort()).toEqual(['color.text-default', 'color.text.default']);
  });

  it('output options brands [izzy] generate only izzy', async () => {
    const { model, kt } = await themeOf({}, options({ brands: ['izzy'] }));
    expect(model.brands).toEqual(['izzy']);
    expect(kt).not.toContain('DsValuesBeta');
    expect(kt).toContain('enum class DsBrand(val id: String) {\n    Izzy("izzy"),\n    ;');
  });

  it('output options brands [gamma] throws', async () => {
    const err = await caught(() => themeOf({}, options({ brands: ['gamma'] })));
    expect(err).toBeInstanceOf(ConfigError);
    expect(String(err)).toMatch(/outputOptions\.android\.brands.*gamma/);
  });

  it('an appearance with no appearanceMode throws', async () => {
    const err = await caught(() => themeOf({ appearances: ['dark', 'sepia'] })); // test input: sepia
    expect(err).toBeInstanceOf(ConfigError);
    expect(String(err)).toMatch(/outputOptions\.android\.appearanceMode.*sepia/);
  });

  it('unsupported type', async () => {
    const set = fixtureSet({
      extra: () => [tok('shadow.card', 'shadow', { color: { colorSpace: 'srgb', components: [0, 0, 0] }, offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) })], // test input
    });
    const err = await caught(() => permutationLiterals(set, options(), PREFIX));
    expect(err).toBeInstanceOf(TokenValueError);
    expect(String(err)).toMatch(/shadow\.card.*shadow/);
    expect(() => buildAndroidModel(set, new Map(), options(), PREFIX)).toThrow(/shadow\.card.*shadow/);
  });

  it('a group that becomes a generated type name is an error', async () => {
    for (const name of ['fonts.size', 'values.x', 'brand.x', 'color-values.x']) {
      const set = fixtureSet({ extra: () => [tok(name, 'dimension', px(1))] }); // test input
      await expect(modelOf(set)).rejects.toThrow(TokenValueError);
    }
  });

  it('a token missing from one permutation is an error naming it', async () => {
    const set = fixtureSet({ extra: (p) => (p.brand === 'beta' ? [] : [tok('space.only', 'dimension', px(2))]) }); // test input
    await expect(modelOf(set)).rejects.toThrow(/space\.only.*beta\|dark/);
  });
});

describe('renderThemeKt', () => {
  it('emits values, instances, accessors, enums and the override', async () => {
    const { kt } = await themeOf();
    expect(kt).toContain('// Do not edit directly, this file was auto-generated.');
    expect(kt).toContain('package agency.izzy.ds.tokens\n');
    expect(kt).toContain('@Immutable\nclass DsColorValues(');
    expect(kt).toContain('@Immutable\nclass DsValues(\n    val color: DsColorValues,\n)');
    expect(kt).toContain('internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error(');
    expect(kt).toContain('object DsColor {');
    expect(kt).toContain('    val textDefault: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textDefault');
    expect(kt).toContain('internal val DsValuesIzzyDark = DsValues(');
    expect(kt).toContain('textDefault = Color(0xffdddacf)'); // Style Dictionary's composeColor: lowercase AARRGGBB
    expect(kt).toContain('internal val DsValuesBetaHighContrast = DsValues(');
    expect(kt).toContain('    val `is`: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.`is`');
    expect(kt).toContain('enum class DsBrand(val id: String) {\n    Izzy("izzy"),\n    Beta("beta"),\n    ;');
    expect(kt).toContain('    HighContrast("high-contrast"),');
    expect(kt).toContain('fun fromId(id: String): DsBrand =');
    expect(kt).toContain('requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsBrand id: " + id }');
    expect(kt).toContain('class DsRenderOverride(val brand: DsBrand?, val appearance: DsAppearance?)');
    expect(kt).toContain('val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }');
    expect(kt).toContain('fun dsSystemAppearance(): DsAppearance = if (isSystemInDarkTheme()) DsAppearance.Dark else DsAppearance.Light');
    // constant groups have no accessor object here: they are their own files
    expect(kt).not.toContain('object DsSpace');
    // order: values classes, LocalDsValues, instances, accessors, enums, override, system appearance
    const order = ['class DsValues(', 'internal val LocalDsValues', 'internal val DsValuesIzzyDark', 'object DsColor {', 'enum class DsBrand', 'class DsRenderOverride', 'fun dsSystemAppearance'];
    const at = order.map((s) => kt.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('escapes ids that reach Kotlin strings', async () => {
    const odd = 'q"\\$x\n'; // test input: a brand id holding a quote, a backslash, a dollar and a newline
    const { kt } = await themeOf({ brands: [odd], appearances: ['dark'] });
    expect(kt).toContain(`    QX(${kotlinString(odd)}),`);
    expect(kotlinString(odd)).toBe('"q\\"\\\\\\$x\\n"');
  });

  it('dark-only set', async () => {
    const { kt } = await themeOf({ appearances: ['dark'] });
    expect(kt).toContain('enum class DsAppearance(val id: String) {\n    Dark("dark"),\n    ;');
    expect(kt).toContain('fun dsSystemAppearance(): DsAppearance = DsAppearance.Dark');
    expect(kt).not.toContain('isSystemInDarkTheme');
  });

  it('skips a typography group', async () => {
    const set = fixtureSet();
    const literals = await permutationLiterals(set, options(), PREFIX);
    const model = buildAndroidModel(set, literals, options(), PREFIX);
    const withTypography = {
      ...model,
      themed: [...model.themed, { object: 'DsTypography', tokens: [{ name: 'typography.body', object: 'DsTypography', property: 'body', type: 'TextStyle' as const }] }],
    };
    const kt = renderThemeKt(withTypography);
    expect(kt).not.toContain('DsTypography');
    expect(kt).not.toContain('typography');
  });

  it('is deterministic', async () => {
    expect((await themeOf()).kt).toBe((await themeOf()).kt);
  });
});

describe('renderThemeBridgeKt', () => {
  it('provides the override in the fixed package', async () => {
    const { model } = await themeOf();
    const kt = renderThemeBridgeKt(model);
    expect(kt).toContain('package agency.izzy.ds.generated\n');
    expect(kt).toContain('import agency.izzy.ds.tokens.LocalDsRenderOverride');
    expect(kt).toContain('object IzzyDsThemeBridge {');
    expect(kt).toContain('fun Provide(brand: String, appearance: String, content: @Composable () -> Unit)');
    expect(kt).toContain('LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))');
  });
});

describe('constantObjectFiles', () => {
  it('writes one compose/object file per constant group under ANDROID_DIST', async () => {
    const set = fixtureSet();
    const model = await modelOf(set);
    const files = await constantObjectFiles(set, model, options(), PREFIX);
    expect(files.map((f) => f.path)).toEqual([
      `${ANDROID_DIST}/kotlin/agency/izzy/ds/tokens/DsRadius.kt`,
      `${ANDROID_DIST}/kotlin/agency/izzy/ds/tokens/DsSpace.kt`,
    ]);
    const space = String(files[1]!.contents);
    expect(space).toContain('object DsSpace {');
    expect(space).toContain('val inlineMd = 16.dp');
    expect(space).toContain('// Do not edit directly, this file was auto-generated.');
    expect(space).not.toContain('Generated on');
    expect(space).toContain('package agency.izzy.ds.tokens\n');
  });

  it('follows packageName', async () => {
    const set = fixtureSet();
    const opts = options({ packageName: 'com.example.ds' });
    const files = await constantObjectFiles(set, await modelOf(set, opts), opts, PREFIX);
    expect(files[0]!.path).toBe(`${ANDROID_DIST}/kotlin/com/example/ds/DsRadius.kt`);
    expect(String(files[0]!.contents)).toContain('package com.example.ds\n');
  });
});
