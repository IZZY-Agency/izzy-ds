// The review of PR #101 (K03-K06, K08, K13): every name the generator declares is kept apart from the names token
// groups, brands and appearances produce, and an input that would give broken Kotlin fails before any is written.
import { describe, expect, it } from 'vitest';
import { androidOutputOptionsSchema, type AndroidOutputOptions } from '../../../src/adapters/android/options.js';
import { buildAndroidModel } from '../../../src/adapters/android/tokens/model.js';
import { declaredNames, pairSuffix } from '../../../src/adapters/android/tokens/names.js';
import { renderMaterialKt } from '../../../src/adapters/android/tokens/render-material.js';
import { renderThemeKt } from '../../../src/adapters/android/tokens/render-theme.js';
import { permutationLiterals } from '../../../src/adapters/android/tokens/sd.js';
import { TokenValueError } from '../../../src/adapters/android/tokens/transforms.js';
import { fontFamiliesFor } from '../../../src/adapters/android/tokens/typography.js';
import type { ResolvedSet, ResolvedToken } from '../../../src/core/seams.js';
import { fixtureRoles, fixtureSet, px, tok, typographyTokens, type FixtureOptions } from './fixtures.js';

const PREFIX = 'ds';
const options = (over: Record<string, unknown> = {}): AndroidOutputOptions => androidOutputOptionsSchema.parse(over);

async function modelOf(set: ResolvedSet, opts = options()) {
  const base = buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
  return { ...base, fontFamilies: fontFamiliesFor(set, base.brands) };
}
async function ktOf(fixture: FixtureOptions, opts = options()) {
  const model = await modelOf(fixtureSet(fixture), opts);
  return { model, theme: renderThemeKt(model), material: renderMaterialKt(model, opts, fixtureRoles()) };
}
const caught = async (f: () => unknown): Promise<Error> => {
  try {
    await f();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a throw');
};
// test input: a typography token in the group `group`
const typographyIn = (group: string, leaf = 'body'): ResolvedToken =>
  tok(`${group}.${leaf}`, 'typography', { fontFamily: 'Space Grotesk', fontSize: px(16), fontWeight: 400, lineHeight: 1.5 });
const dsThemeBody = (material: string) => material.slice(material.indexOf('fun DsTheme('));

describe('K03: DsTheme locals never take a token group name', () => {
  it('a typography group named content or remember compiles to underscore locals and passes the content parameter on', async () => {
    const { material } = await ktOf({ extra: () => [...typographyTokens(), typographyIn('content', 'title'), typographyIn('remember', 'caption')] });
    const body = dsThemeBody(material);
    const locals = [...body.matchAll(/^ {4}val (\S+) =/gm)].map((m) => m[1]!);
    expect(locals).toEqual(['values_', 'content_', 'remember_', 'typography_']);
    for (const l of locals) expect(l).toContain('_'); // a token group (^[a-z][a-z0-9-]*$) never gives an underscore
    expect(body).toContain('        LocalDsContent provides content_,');
    expect(body).toContain('typography = dsMaterialTypography(content_, remember_, typography_), shapes = dsShapes(values_), content = content)');
    expect(body).toContain('    val content_ = remember(brand, appearance, fonts) { dsContentFor(brand, appearance, fonts) }');
  });

  it('groups named fonts, brand and appearance are refused as generated names, naming the token and asking for a rename', async () => {
    for (const [group, object] of [['fonts', 'DsFonts'], ['brand', 'DsBrand'], ['appearance', 'DsAppearance']] as const) {
      const err = await caught(() => ktOf({ extra: () => [...typographyTokens(), typographyIn(group)] }));
      expect(err).toBeInstanceOf(TokenValueError);
      expect(err.message).toContain(`${group}.body`);
      expect(err.message).toContain(object);
      expect(err.message).toMatch(/rename/);
    }
  });
});

// Issue M01 and M02 of the tokens review, reachable once the adapter is registered
describe('M01: a typography group named color-scheme beside the scheme dispatcher', () => {
  it('is accepted: the two dsColorSchemeFor functions differ in their parameters, and both are generated', async () => {
    const { material } = await ktOf({ extra: () => [...typographyTokens(), typographyIn('color-scheme', 'caption')] });
    expect(material).toMatch(/fun dsColorSchemeFor\(brand: DsBrand, appearance: DsAppearance\)/);
    expect(material).toMatch(/fun dsColorSchemeFor\(brand: DsBrand, appearance: DsAppearance, fonts: DsFonts\)/);
  });

  it('two functions of one name and one arity are still refused', async () => {
    // the typography group named fonts etc. stay refused above; here a theme value group of the scheme dispatcher's own name
    const err = await caught(() => ktOf({ extra: () => [...typographyTokens(), typographyIn('values')] }));
    expect(err).toBeInstanceOf(TokenValueError);
  });
});

describe('M02: the JVM classes of DsTheme.kt and DsMaterialTheme.kt', () => {
  it.each([['theme-kt', 'DsThemeKt'], ['material-theme-kt', 'DsMaterialThemeKt']])('a constant group %s is refused as %s, naming the token', async (group, object) => {
    const err = await caught(() => ktOf({ extra: () => [...typographyTokens(), tok(`${group}.gap`, 'dimension', px(4))] }));
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toContain(`${group}.gap`);
    expect(err.message).toContain(object);
    expect(err.message).toMatch(/rename/);
  });
});

describe('K04: one suffix per brand and appearance pair', () => {
  it('pairSuffix keeps the names of ordinary sets', () => {
    expect(pairSuffix('izzy', 'dark')).toBe('IzzyDark');
    expect(pairSuffix('izzy', 'high-contrast')).toBe('IzzyHighContrast');
  });

  it('two pairs that join to one suffix are refused before any Kotlin, naming both pairs', async () => {
    // test input: acme/dark-high-contrast and acme-dark/high-contrast both join to AcmeDarkHighContrast
    const set = fixtureSet({ brands: ['acme', 'acme-dark'], appearances: ['dark-high-contrast', 'high-contrast'] });
    const err = await caught(() => modelOf(set));
    expect(err.message).toContain('"acme" / "dark-high-contrast"');
    expect(err.message).toContain('"acme-dark" / "high-contrast"');
    expect(err.message).toContain('AcmeDarkHighContrast');
    expect(err.message).toMatch(/rename/);
  });

  it('near pairs that stay apart generate distinct declarations, used by every reference', async () => {
    const { theme, material } = await ktOf({ brands: ['acme', 'acme-dark'], appearances: ['dark', 'high-contrast'], extra: typographyTokens });
    for (const s of ['AcmeDark', 'AcmeHighContrast', 'AcmeDarkDark', 'AcmeDarkHighContrast']) {
      expect(theme).toContain(`internal val DsValues${s} = DsValues(`);
      expect(material).toContain(`internal val DsColorScheme${s} = `);
      expect(material).toContain(`internal fun dsTypography${s}(fonts: DsFonts)`);
      expect(material).toContain(`-> DsValues${s}\n`);
    }
  });
});

describe('K05: enum entries never meet the enum class own members', () => {
  it('a brand or appearance named companion is refused with a rename instruction', async () => {
    for (const fixture of [{ brands: ['izzy', 'companion'] }, { appearances: ['dark', 'companion'] }]) {
      const err = await caught(() => modelOf(fixtureSet(fixture), options({ appearanceMode: { dark: 'dark', light: 'light', 'high-contrast': 'light', companion: 'light' } })));
      expect(err.message).toContain('"companion"');
      expect(err.message).toContain('Companion');
      expect(err.message).toMatch(/rename/);
    }
  });

  it('fromId names no class an entry could shadow', async () => {
    const { theme } = await ktOf({ extra: typographyTokens });
    expect(theme).toContain('            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsBrand id: " + id }');
    expect(theme).not.toContain('IllegalArgumentException');
  });
});

describe('K06: token objects never meet a generated per-permutation name', () => {
  it.each([
    ['values-izzy-dark.gap', 'DsValuesIzzyDark'],
    ['color-scheme-izzy-dark.gap', 'DsColorSchemeIzzyDark'],
  ])('%s is refused: its object is %s', async (name, object) => {
    const err = await caught(() => modelOf(fixtureSet({ extra: () => [tok(name, 'dimension', px(4))] }))); // test input
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toContain(name);
    expect(err.message).toContain(object);
    expect(err.message).toMatch(/rename the group/);
  });

  it('declaredNames lists every name the generator declares for the axes, once', async () => {
    const model = await modelOf(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'light'], extra: typographyTokens }));
    const names = declaredNames(model).map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of [
      'DsValues', 'LocalDsValues', 'DsBrand', 'DsAppearance', 'DsRenderOverride', 'LocalDsRenderOverride', 'dsSystemAppearance',
      'DsFonts', 'LocalDsFonts', 'DsFontWeights', 'dsVariableFontFamily', 'dsStaticFontFamily', 'dsMaterialTypography', 'dsShapes',
      'dsValuesFor', 'dsColorSchemeFor', 'DsTheme', 'DsMatrix', 'DsMaterialTheme',
      'DsValuesIzzyDark', 'DsValuesIzzyLight', 'DsColorSchemeIzzyDark', 'DsColorSchemeIzzyLight',
      'DsColor', 'DsColorValues', 'DsTypography', 'DsTypographyValues', 'LocalDsTypography', 'dsTypographyFor', 'dsTypographyIzzyDark',
      'DsSpace', 'DsRadius',
    ]) expect(names).toContain(n);
  });
});

describe('K08: a token keeps its type and tier in every permutation', () => {
  it('a token whose type differs between permutations is refused, naming the token and both permutations', async () => {
    // test input: probe.x is a dimension in izzy/dark and a number elsewhere
    const extra = (p: { brand: string; appearance: string }) => [p.brand === 'izzy' && p.appearance === 'dark' ? tok('probe.x', 'dimension', px(2)) : tok('probe.x', 'number', 3)];
    const err = await caught(() => modelOf(fixtureSet({ extra })));
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toMatch(/^probe\.x: /);
    expect(err.message).toContain('izzy|dark');
    expect(err.message).toContain('izzy|light');
    expect(err.message).toMatch(/dimension.*number/);
  });

  it('a token whose tier differs between permutations is refused the same way', async () => {
    const extra = (p: { brand: string }) => [tok('probe.y', 'dimension', px(2), p.brand === 'izzy' ? 'semantic' : 'component')]; // test input
    const err = await caught(() => modelOf(fixtureSet({ extra })));
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toContain('probe.y');
    expect(err.message).toMatch(/semantic.*component/);
    expect(err.message).toContain('beta|dark');
  });
});

describe('K13: a name that gives no Kotlin identifier is reported with its path', () => {
  it('space.- names the token, says how to rename it and never says Swift', async () => {
    const err = await caught(() => modelOf(fixtureSet({ extra: () => [tok('space.-', 'dimension', px(4))] }))); // test input
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toMatch(/^space\.-: /);
    expect(err.message).toMatch(/letter or digit/);
    expect(err.message).not.toMatch(/Swift/);
  });
});
