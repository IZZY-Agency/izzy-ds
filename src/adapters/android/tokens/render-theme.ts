// DsTheme.kt and the theme bridge (Plan 6 Task 3). DsTheme.kt holds, in order: the @Immutable values class of each
// themed group and the root DsValues; LocalDsValues; one DsValues instance per theme brand × appearance; the
// accessor objects; the DsBrand and DsAppearance enums; the render override; dsSystemAppearance(). Typography groups
// are left to DsMaterialTheme.kt (Task 4): their TextStyles need the app's DsFonts.
import { kotlinString } from '../../../core/escape.js';
import type { AndroidModel, ModelToken } from './model.js';
import { enumEntries, groupField, valuesClassOf, valuesInstance } from './names.js';

export const GENERATED_HEADER = '// Do not edit directly, this file was auto-generated.';
export const BRIDGE_PACKAGE = 'agency.izzy.ds.generated';

// Issue #164: the kit adds these files to the app's sources, so a team's own Lint run with compose-lint-checks reports
// on them. Each declaration that knowingly trips one of its checks carries the suppression, with the reason above it
// (`// izzy-ds: <reason>`, as for a suppression in app code). Nothing else in the output trips a Lint check.
/** Above each CompositionLocal of the generated theme (DsTheme.kt, DsMaterialTheme.kt). */
export const COMPOSITION_LOCAL_SUPPRESSION = [
  '// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme',
  '@Suppress("ComposeCompositionLocalUsage")',
] as const;
/** Above `annotation class DsMatrix` (DsMatrix.kt). */
export const MATRIX_NAME_SUPPRESSION = [
  "// izzy-ds: DsMatrix is izzy-ds's public annotation name, which apps use; a lint's Previews-suffix naming convention is no reason to rename it",
  '@Suppress("ComposePreviewNaming")',
] as const;

export { enumEntries, groupField, upperCamel, valuesInstance } from './names.js';

const isTypography = (g: { tokens: ModelToken[] }) => g.tokens.every((t) => t.type === 'TextStyle');

function enumKt(name: string, entries: string[], ids: readonly string[]): string[] {
  return [
    `enum class ${name}(val id: String) {`,
    ...entries.map((e, i) => `    ${e}(${kotlinString(ids[i]!)}),`),
    '    ;',
    '',
    '    companion object {',
    `        fun fromId(id: String): ${name} =`,
    `            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown ${name} id: " + id }`,
    '    }',
    '}',
  ];
}

export function renderThemeKt(model: AndroidModel): string {
  const groups = model.themed.filter((g) => !isTypography(g));
  const brands = enumEntries('brand', model.brands);
  const appearances = enumEntries('appearance', model.appearances);
  const lines: string[] = [GENERATED_HEADER, '', `package ${model.packageName}`, ''];
  const { light, dark } = model.system;
  const systemAware = light !== null && dark !== null;
  lines.push(
    'import androidx.compose.animation.core.CubicBezierEasing',
    'import androidx.compose.animation.core.Easing',
    ...(systemAware ? ['import androidx.compose.foundation.isSystemInDarkTheme'] : []),
    'import androidx.compose.runtime.Composable',
    'import androidx.compose.runtime.Immutable',
    'import androidx.compose.runtime.ReadOnlyComposable',
    'import androidx.compose.runtime.staticCompositionLocalOf',
    'import androidx.compose.ui.graphics.Color',
    'import androidx.compose.ui.text.font.FontWeight',
    'import androidx.compose.ui.unit.Dp',
    'import androidx.compose.ui.unit.TextUnit',
    'import androidx.compose.ui.unit.dp',
    'import androidx.compose.ui.unit.sp',
    '',
  );

  // 1. values classes
  for (const g of groups) {
    lines.push('@Immutable', `class ${valuesClassOf(g.object)}(`, ...g.tokens.map((t) => `    val ${t.property}: ${t.type},`), ')', '');
  }
  lines.push('@Immutable', 'class DsValues(', ...groups.map((g) => `    val ${groupField(g.object)}: ${valuesClassOf(g.object)},`), ')', '');

  // 2. the composition local
  lines.push(...COMPOSITION_LOCAL_SUPPRESSION, 'internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error("No DsValues provided: wrap the content in DsTheme { }") }', '');

  // 3. one instance per theme permutation
  for (const v of model.values) {
    lines.push(`internal val ${valuesInstance(v.brand, v.appearance)} = DsValues(`);
    for (const g of groups) {
      lines.push(`    ${groupField(g.object)} = ${valuesClassOf(g.object)}(`);
      for (const t of g.tokens) lines.push(`        ${t.property} = ${v.literals.get(t.name)!},`);
      lines.push('    ),');
    }
    lines.push(')', '');
  }

  // 4. accessors
  for (const g of groups) {
    lines.push(`object ${g.object} {`);
    for (const t of g.tokens) {
      lines.push(`    val ${t.property}: ${t.type} @Composable @ReadOnlyComposable get() = LocalDsValues.current.${groupField(g.object)}.${t.property}`);
    }
    lines.push('}', '');
  }

  // 5. enums
  lines.push(...enumKt('DsBrand', brands, model.brands), '', ...enumKt('DsAppearance', appearances, model.appearances), '');

  // 6. the render override
  lines.push(
    'class DsRenderOverride(val brand: DsBrand?, val appearance: DsAppearance?)',
    '',
    ...COMPOSITION_LOCAL_SUPPRESSION,
    'val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }',
    '',
  );

  // 7. the system appearance (systemAppearances): follows the system when both modes have an appearance
  const entry = (id: string) => `DsAppearance.${appearances[model.appearances.indexOf(id)]!}`;
  if (systemAware) {
    lines.push('@Composable', '@ReadOnlyComposable', `fun dsSystemAppearance(): DsAppearance = if (isSystemInDarkTheme()) ${entry(dark!)} else ${entry(light!)}`);
  } else {
    lines.push(`fun dsSystemAppearance(): DsAppearance = ${entry(model.defaultAppearance)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderThemeBridgeKt(model: AndroidModel): string {
  const p = model.packageName;
  return [
    GENERATED_HEADER,
    '',
    `package ${BRIDGE_PACKAGE}`,
    '',
    'import androidx.compose.runtime.Composable',
    'import androidx.compose.runtime.CompositionLocalProvider',
    `import ${p}.DsAppearance`,
    `import ${p}.DsBrand`,
    `import ${p}.DsRenderOverride`,
    `import ${p}.LocalDsRenderOverride`,
    '',
    '// The kit renders previews in a brand and appearance through this object: the only generated symbol it references.',
    'object IzzyDsThemeBridge {',
    '    @Composable',
    '    fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) {',
    '        CompositionLocalProvider(LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))) {',
    '            content()',
    '        }',
    '    }',
    '}',
    '',
  ].join('\n');
}
