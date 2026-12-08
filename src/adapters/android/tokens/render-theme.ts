// DsTheme.kt and the theme bridge (Plan 6 Task 3). DsTheme.kt holds, in order: the @Immutable values class of each
// themed group and the root DsValues; LocalDsValues; one DsValues instance per theme brand × appearance; the
// accessor objects; the DsBrand and DsAppearance enums; the render override; dsSystemAppearance(). Typography groups
// are left to DsMaterialTheme.kt (Task 4): their TextStyles need the app's DsFonts.
import { kotlinString } from '../../../core/escape.js';
import { kotlinName } from '../kotlin-names.js';
import type { AndroidModel, ModelToken } from './model.js';

export const GENERATED_HEADER = '// Do not edit directly, this file was auto-generated.';
export const BRIDGE_PACKAGE = 'agency.izzy.ds.generated';

/** 'high-contrast' → 'HighContrast'. */
export function upperCamel(id: string): string {
  return id
    .split(/[^A-Za-z0-9]+/)
    .filter((s) => s !== '')
    .map((s) => s[0]!.toUpperCase() + s.slice(1))
    .join('');
}

/** The Kotlin enum entry for a brand or appearance id; two ids with one entry, or an id with none, throw. */
export function enumEntries(kind: 'brand' | 'appearance', ids: readonly string[]): string[] {
  const seen = new Map<string, string>();
  return ids.map((id) => {
    const raw = upperCamel(id);
    let entry: string;
    try {
      entry = kotlinName(raw);
    } catch {
      throw new Error(`the ${kind} ${JSON.stringify(id)} gives no Kotlin enum entry (${JSON.stringify(raw)}); start it with a letter`);
    }
    const other = seen.get(entry);
    if (other !== undefined) throw new Error(`the ${kind}s ${JSON.stringify(other)} and ${JSON.stringify(id)} both become the Kotlin enum entry ${entry}`);
    seen.set(entry, id);
    return entry;
  });
}

/** 'DsColor' → 'color', 'DsLetterSpacing' → 'letterSpacing': the group's field in DsValues. */
export function groupField(object: string): string {
  const bare = object.slice(2);
  return kotlinName(bare[0]!.toLowerCase() + bare.slice(1));
}

export const valuesInstance = (brand: string, appearance: string) => kotlinName(`DsValues${upperCamel(brand)}${upperCamel(appearance)}`);

const isTypography = (g: { tokens: ModelToken[] }) => g.tokens.every((t) => t.type === 'TextStyle');

function enumKt(name: string, entries: string[], ids: readonly string[]): string[] {
  return [
    `enum class ${name}(val id: String) {`,
    ...entries.map((e, i) => `    ${e}(${kotlinString(ids[i]!)}),`),
    '    ;',
    '',
    '    companion object {',
    `        fun fromId(id: String): ${name} =`,
    `            entries.firstOrNull { it.id == id } ?: throw IllegalArgumentException("Unknown ${name} id: " + id)`,
    '    }',
    '}',
  ];
}

export function renderThemeKt(model: AndroidModel): string {
  const groups = model.themed.filter((g) => !isTypography(g));
  const brands = enumEntries('brand', model.brands);
  const appearances = enumEntries('appearance', model.appearances);
  const lines: string[] = [GENERATED_HEADER, '', `package ${model.packageName}`, ''];
  const systemAware = model.appearances.includes('light') && model.appearances.includes('dark');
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
    lines.push('@Immutable', `class ${g.object}Values(`, ...g.tokens.map((t) => `    val ${t.property}: ${t.type},`), ')', '');
  }
  lines.push('@Immutable', 'class DsValues(', ...groups.map((g) => `    val ${groupField(g.object)}: ${g.object}Values,`), ')', '');

  // 2. the composition local
  lines.push('internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error("No DsValues provided: wrap the content in DsTheme { }") }', '');

  // 3. one instance per theme permutation
  for (const v of model.values) {
    lines.push(`internal val ${valuesInstance(v.brand, v.appearance)} = DsValues(`);
    for (const g of groups) {
      lines.push(`    ${groupField(g.object)} = ${g.object}Values(`);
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
    'val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }',
    '',
  );

  // 7. the system appearance: light/dark follow the system when both exist; high contrast is never chosen automatically
  const entry = (id: string) => `DsAppearance.${appearances[model.appearances.indexOf(id)]!}`;
  if (systemAware) {
    lines.push('@Composable', '@ReadOnlyComposable', `fun dsSystemAppearance(): DsAppearance = if (isSystemInDarkTheme()) ${entry('dark')} else ${entry('light')}`);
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
