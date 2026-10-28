import { describe, expect, it } from 'vitest';
import { M3_COLOR_ROLES, M3_SHAPE_ROLES, M3_TYPE_ROLES, type M3Mapping } from '../../../src/adapters/android/m3-roles.js';
import { androidAliases } from '../../../src/adapters/android/suppressions.js';
import { tokenUsageInSource } from '../../../src/adapters/android/usage.js';
import { indexRegistry, type Registry, type RegistryToken } from '../../../src/core/registry.js';

// Test input: a registry with the android names Plan 0's platformNames produces (no backticks).
const tok = (name: string, android: string, type: RegistryToken['type'] = 'color'): RegistryToken => ({
  name, type, tier: 'semantic', names: { web: `--izzy-${name.replaceAll('.', '-')}`, ios: `Ds.${name}`, android }, aliases: [],
});
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    tok('color.is', 'DsColor.is'),
    tok('color.text.muted', 'DsColor.textMuted'),
    tok('color.action.primary', 'DsColor.actionPrimary'),
    tok('space.inline.md', 'DsSpace.inlineMd', 'dimension'),
    tok('typography.body-lg', 'DsTypography.bodyLg', 'typography'),
    tok('radius.control', 'DsRadius.control', 'dimension'),
  ],
  generated: { web: [], ios: [], android: [] },
};
const index = indexRegistry(registry);
const roles = (): M3Mapping => ({
  colorScheme: Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.action.primary'])) as M3Mapping['colorScheme'],
  typography: Object.fromEntries(M3_TYPE_ROLES.map((r) => [r, 'typography.body.md'])) as M3Mapping['typography'],
  shapes: Object.fromEntries(M3_SHAPE_ROLES.map((r) => [r, 'radius.control'])) as M3Mapping['shapes'],
});
const aliases = androidAliases({ ...roles(), colorScheme: { ...roles().colorScheme, primary: 'color.action.primary', error: 'color.is' } });

describe('androidAliases', () => {
  it('maps the three Material accessors', () => {
    expect(aliases['MaterialTheme.colorScheme.primary']).toBe('color.action.primary');
    expect(aliases['MaterialTheme.colorScheme.error']).toBe('color.is');
    expect(aliases['MaterialTheme.typography.bodyLarge']).toBe('typography.body.md');
    expect(aliases['MaterialTheme.shapes.small']).toBe('radius.control');
    expect(Object.keys(aliases)).toHaveLength(M3_COLOR_ROLES.length + M3_TYPE_ROLES.length + M3_SHAPE_ROLES.length);
  });
});

describe('tokenUsageInSource', () => {
  it('collects tokens and aliases, skipping comments and strings, matching backticked keywords', () => {
    const src = [
      'import agency.izzy.ds.generated.DsColor',
      '// DsColor.textMuted in a comment',
      'val note = "DsColor.textMuted in a string"',
      'Box(Modifier.padding(DsSpace.inlineMd).background(DsColor.`is`), color = MaterialTheme.colorScheme.primary)',
    ].join('\n');
    expect(tokenUsageInSource(src, index, aliases)).toEqual(['color.action.primary', 'color.is', 'space.inline.md']);
  });
  it('resolves a member chain to its longest known prefix, and spaced chains', () => {
    const src = 'val c = DsColor.textMuted.copy(alpha = 0.5f)\nval r = DsRadius\n  .control\nval q = MaterialTheme.shapes.small';
    expect(tokenUsageInSource(src, index, aliases)).toEqual(['color.text.muted', 'radius.control']);
  });
  it('sees code inside string templates, and ignores unknown or web-name keys', () => {
    expect(tokenUsageInSource('val s = "${DsSpace.inlineMd}px"', index, aliases)).toEqual(['space.inline.md']);
    expect(tokenUsageInSource('val x = DsColor.nothing + Foo.bar', index, aliases)).toEqual([]);
  });
  it('finds a hyphenated typography token', () => {
    expect(tokenUsageInSource('Text(style = DsTypography.bodyLg)', index, aliases)).toEqual(['typography.body-lg']);
  });
  it('returns sorted unique names', () => {
    expect(tokenUsageInSource('DsSpace.inlineMd; DsColor.textMuted; DsSpace.inlineMd', index, aliases)).toEqual(['color.text.muted', 'space.inline.md']);
  });
});
