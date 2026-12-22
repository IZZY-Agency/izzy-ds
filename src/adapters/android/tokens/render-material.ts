// DsMaterialTheme.kt (Plan 6 Task 4): DsFonts and LocalDsFonts, DsFontWeights and the font helpers, the typography
// values with their accessors and per-permutation builders, one Material colour scheme per theme permutation, and
// the @Composable DsTheme that wraps MaterialTheme. Every Material role is set from the resolved M3Mapping; no
// Material default is left in place. The file imports no R class and names no font resource: fonts come from the app.
import { kotlinString } from '../../../core/escape.js';
import { TokenValueError } from './kotlin-values.js';
import { M3_COLOR_ROLES, M3_SHAPE_ROLES, M3_TYPE_ROLES, type M3Mapping } from '../m3-roles.js';
import type { AndroidOutputOptions } from '../options.js';
import type { AndroidModel, ModelToken } from './model.js';
import { builderOf, dispatcherOf, enumEntries, groupField, localOf, schemeOf, themeLocal, valuesClassOf, valuesInstance } from './names.js';
import { COMPOSITION_LOCAL_SUPPRESSION, GENERATED_HEADER } from './render-theme.js';

type Group = AndroidModel['themed'][number];
const isTypography = (g: Group) => g.tokens.every((t) => t.type === 'TextStyle');


const LOCAL_FONTS_MESSAGE =
  "No DsFonts: build DsFonts from your app's own font resources (dsVariableFontFamily or dsStaticFontFamily, " +
  'with DsFontWeights) and pass it as DsTheme(fonts = …) or provide it through LocalDsFonts';

export function renderMaterialKt(model: AndroidModel, options: AndroidOutputOptions, roles: M3Mapping): string {
  const brands = enumEntries('brand', model.brands);
  const appearances = enumEntries('appearance', model.appearances);
  const brandEntry = (b: string) => `DsBrand.${brands[model.brands.indexOf(b)]!}`;
  const appearanceEntry = (a: string) => `DsAppearance.${appearances[model.appearances.indexOf(a)]!}`;

  const typographyGroups = model.themed.filter(isTypography);
  const where = new Map<string, { group: Group; token: ModelToken; themed: boolean }>();
  for (const g of model.themed) for (const t of g.tokens) where.set(t.name, { group: g, token: t, themed: true });
  for (const g of model.constants) for (const t of g.tokens) where.set(t.name, { group: g, token: t, themed: false });
  const lookup = (role: string, name: string) => {
    const hit = where.get(name);
    if (hit === undefined) throw new TokenValueError(name, `maps the Material role ${role} but has no Kotlin value`);
    return hit;
  };

  const L: string[] = [GENERATED_HEADER, '', `package ${model.packageName}`, ''];
  L.push(
    'import androidx.annotation.FontRes',
    'import androidx.compose.foundation.shape.RoundedCornerShape',
    'import androidx.compose.material3.MaterialTheme',
    'import androidx.compose.material3.Shapes',
    'import androidx.compose.material3.Typography',
    'import androidx.compose.material3.darkColorScheme',
    'import androidx.compose.material3.lightColorScheme',
    'import androidx.compose.runtime.Composable',
    'import androidx.compose.runtime.CompositionLocalProvider',
    'import androidx.compose.runtime.Immutable',
    'import androidx.compose.runtime.ReadOnlyComposable',
    'import androidx.compose.runtime.remember',
    'import androidx.compose.runtime.staticCompositionLocalOf',
    'import androidx.compose.ui.text.ExperimentalTextApi',
    'import androidx.compose.ui.text.TextStyle',
    'import androidx.compose.ui.text.font.Font',
    'import androidx.compose.ui.text.font.FontFamily',
    'import androidx.compose.ui.text.font.FontVariation',
    'import androidx.compose.ui.text.font.FontWeight',
    'import androidx.compose.ui.unit.em',
    'import androidx.compose.ui.unit.sp',
    '',
  );

  // Fonts --------------------------------------------------------------------------------------------------------
  const fonts = model.fontFamilies;
  L.push(
    fonts.length === 0 ? 'class DsFonts' : `data class DsFonts(${fonts.map((f) => `val ${f.property}: FontFamily`).join(', ')})`,
    '',
    ...COMPOSITION_LOCAL_SUPPRESSION,
    `val LocalDsFonts = staticCompositionLocalOf<DsFonts> { error(${kotlinString(LOCAL_FONTS_MESSAGE)}) }`,
    '',
    '// The weights each family is used at, for dsVariableFontFamily / dsStaticFontFamily.',
    'object DsFontWeights {',
    ...fonts
      .filter((f) => f.weights.length > 0)
      .map((f) => `    val ${f.property}: List<FontWeight> = listOf(${f.weights.map((w) => `FontWeight(${w})`).join(', ')})`),
    '}',
    '',
    '// One variable font file, instanced at each weight.',
    '@OptIn(ExperimentalTextApi::class)',
    'fun dsVariableFontFamily(@FontRes resId: Int, weights: List<FontWeight>): FontFamily =',
    '    FontFamily(weights.map { w -> Font(resId, weight = w, variationSettings = FontVariation.Settings(FontVariation.weight(w.weight))) })',
    '',
    '// One static font file per weight: weights[i] is resIds[i].',
    'fun dsStaticFontFamily(weights: List<FontWeight>, resIds: List<Int>): FontFamily {',
    '    require(weights.size == resIds.size) { "dsStaticFontFamily: " + weights.size + " weights but " + resIds.size + " font resources" }',
    '    return FontFamily(weights.zip(resIds) { w, id -> Font(id, weight = w) })',
    '}',
    '',
  );

  // Typography ---------------------------------------------------------------------------------------------------
  for (const g of typographyGroups) {
    L.push('@Immutable', `class ${valuesClassOf(g.object)}(`, ...g.tokens.map((t) => `    val ${t.property}: TextStyle,`), ')', '');
    L.push(...COMPOSITION_LOCAL_SUPPRESSION, `internal val ${localOf(g.object)} = staticCompositionLocalOf<${valuesClassOf(g.object)}> { error("No ${valuesClassOf(g.object)} provided: wrap the content in DsTheme { }") }`, '');
    L.push(`object ${g.object} {`);
    for (const t of g.tokens) L.push(`    val ${t.property}: TextStyle @Composable @ReadOnlyComposable get() = ${localOf(g.object)}.current.${t.property}`);
    L.push('}', '');
    for (const v of model.values) {
      L.push(`internal fun ${builderOf(g.object, v.brand, v.appearance)}(fonts: DsFonts): ${valuesClassOf(g.object)} = ${valuesClassOf(g.object)}(`);
      for (const t of g.tokens) L.push(`    ${t.property} = ${v.literals.get(t.name)!},`);
      L.push(')', '');
    }
  }

  // Colour schemes -----------------------------------------------------------------------------------------------
  for (const v of model.values) {
    const fn = options.appearanceMode[v.appearance] === 'dark' ? 'darkColorScheme' : 'lightColorScheme';
    L.push(`internal val ${schemeOf(v.brand, v.appearance)} = ${fn}(`);
    for (const role of M3_COLOR_ROLES) {
      const { group, token, themed } = lookup(`colorScheme.${role}`, roles.colorScheme[role]);
      if (!themed || token.type !== 'Color') throw new TokenValueError(token.name, `maps colorScheme.${role} but is not a themed colour`);
      L.push(`    ${role} = ${valuesInstance(v.brand, v.appearance)}.${groupField(group.object)}.${token.property},`);
    }
    L.push(')', '');
  }

  // Material typography and shapes ------------------------------------------------------------------------------
  const typeParams = typographyGroups.map((g) => `${groupField(g.object)}: ${valuesClassOf(g.object)}`);
  L.push(`internal fun dsMaterialTypography(${typeParams.join(', ')}): Typography = Typography(`);
  for (const role of M3_TYPE_ROLES) {
    const { group, token } = lookup(`typography.${role}`, roles.typography[role]);
    if (token.type !== 'TextStyle') throw new TokenValueError(token.name, `maps typography.${role} but is not a typography token`);
    L.push(`    ${role} = ${groupField(group.object)}.${token.property},`);
  }
  L.push(')', '');
  L.push('internal fun dsShapes(values: DsValues): Shapes = Shapes(');
  for (const role of M3_SHAPE_ROLES) {
    const { group, token, themed } = lookup(`shapes.${role}`, roles.shapes[role]);
    if (token.type !== 'Dp') throw new TokenValueError(token.name, `maps shapes.${role} but is ${token.type}, not a Dp dimension`);
    for (const v of model.values) {
      const literal = v.literals.get(token.name)!;
      if (literal.startsWith('-')) {
        throw new TokenValueError(token.name, `maps shapes.${role} but is ${literal} in ${v.brand} / ${v.appearance}; a Compose corner radius must be 0 or more`);
      }
    }
    const ref = themed ? `values.${groupField(group.object)}.${token.property}` : `${group.object}.${token.property}`;
    L.push(`    ${role} = RoundedCornerShape(${ref}),`);
  }
  L.push(')', '');

  // Permutation dispatch -----------------------------------------------------------------------------------------
  const dispatch = (signature: string, pick: (brand: string, appearance: string) => string) => {
    L.push(`${signature} = when (brand) {`);
    for (const b of model.brands) {
      L.push(`    ${brandEntry(b)} -> when (appearance) {`);
      for (const a of model.appearances) L.push(`        ${appearanceEntry(a)} -> ${pick(b, a)}`);
      L.push('    }');
    }
    L.push('}', '');
  };
  dispatch('internal fun dsValuesFor(brand: DsBrand, appearance: DsAppearance): DsValues', valuesInstance);
  dispatch('internal fun dsColorSchemeFor(brand: DsBrand, appearance: DsAppearance): androidx.compose.material3.ColorScheme', schemeOf);
  for (const g of typographyGroups) {
    dispatch(`internal fun ${dispatcherOf(g.object)}(brand: DsBrand, appearance: DsAppearance, fonts: DsFonts): ${valuesClassOf(g.object)}`, (b, a) => `${builderOf(g.object, b, a)}(fonts)`);
  }

  // DsTheme ------------------------------------------------------------------------------------------------------
  L.push(
    '@Composable',
    'fun DsTheme(',
    `    brand: DsBrand = LocalDsRenderOverride.current?.brand ?: ${brandEntry(model.defaultBrand)},`,
    '    appearance: DsAppearance = LocalDsRenderOverride.current?.appearance ?: dsSystemAppearance(),',
    `    fonts: DsFonts = ${fonts.length === 0 ? 'DsFonts()' : 'LocalDsFonts.current'},`,
    '    content: @Composable () -> Unit,',
    ') {',
    `    val ${themeLocal('values')} = dsValuesFor(brand, appearance)`,
  );
  const local = (g: Group) => themeLocal(groupField(g.object));
  for (const g of typographyGroups) L.push(`    val ${local(g)} = remember(brand, appearance, fonts) { ${dispatcherOf(g.object)}(brand, appearance, fonts) }`);
  L.push(
    '    CompositionLocalProvider(',
    `        LocalDsValues provides ${themeLocal('values')},`,
    '        LocalDsFonts provides fonts,',
    ...typographyGroups.map((g) => `        ${localOf(g.object)} provides ${local(g)},`),
    '    ) {',
    `        MaterialTheme(colorScheme = dsColorSchemeFor(brand, appearance), typography = dsMaterialTypography(${typographyGroups.map(local).join(', ')}), shapes = dsShapes(${themeLocal('values')}), content = content)`,
    '    }',
    '}',
  );
  return `${L.join('\n')}\n`;
}
