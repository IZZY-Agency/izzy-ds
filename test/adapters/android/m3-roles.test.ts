import { describe, expect, it } from 'vitest';
import {
  M3_AUTO_SOURCES, M3_COLOR_ROLES, M3_SHAPE_ROLES, M3_TYPE_ROLES, M3MappingError, resolveM3Mapping,
} from '../../../src/adapters/android/m3-roles.js';
import type { DtcgType } from '../../../src/core/names.js';
import { STANDARD_TOKENS, standardMatch } from '../../../src/core/standard-tokens.js';

const auto = { colorScheme: 'auto', typography: 'auto', shapes: 'auto' } as const;
const tokens = (names: Record<string, DtcgType>) => new Map(Object.entries(names));

// IZZY's real names (Plan 4 Task 18): 13 semantic colours, 4 typography, 2 radii.
const IZZY: Record<string, DtcgType> = {
  'color.text.default': 'color', 'color.text.muted': 'color', 'color.text.on-action': 'color', 'color.text.link': 'color',
  'color.surface.page': 'color', 'color.surface.raised': 'color', 'color.action.primary': 'color',
  'color.border.control': 'color', 'color.border.divider': 'color', 'color.focus.ring': 'color',
  'color.status.error': 'color', 'color.status.success': 'color', 'color.action.secondary': 'color',
  'typography.title': 'typography', 'typography.body': 'typography', 'typography.label': 'typography',
  'typography.eyebrow': 'typography',
  'radius.control': 'dimension', 'radius.surface': 'dimension',
};

describe('M3 roles', () => {
  it('has the 48 material3 1.4.0 colour roles', () => {
    expect(M3_COLOR_ROLES).toHaveLength(48);
    expect(new Set(M3_COLOR_ROLES).size).toBe(48);
    expect(M3_COLOR_ROLES.at(-1)).toBe('onTertiaryFixedVariant');
    expect(Object.keys(M3_AUTO_SOURCES.colorScheme).sort()).toEqual([...M3_COLOR_ROLES].sort());
    expect(Object.keys(M3_AUTO_SOURCES.typography).sort()).toEqual([...M3_TYPE_ROLES].sort());
    expect(Object.keys(M3_AUTO_SOURCES.shapes).sort()).toEqual([...M3_SHAPE_ROLES].sort());
  });

  it("every 'auto' candidate is standard", () => {
    const groups: [Record<string, readonly string[]>, DtcgType][] = [
      [M3_AUTO_SOURCES.colorScheme, 'color'], [M3_AUTO_SOURCES.typography, 'typography'], [M3_AUTO_SOURCES.shapes, 'dimension'],
    ];
    for (const [sources, type] of groups) {
      for (const chain of Object.values(sources)) {
        for (const name of chain) {
          const m = standardMatch(name);
          const ok = m?.kind === 'token' ? m.token.type === type : m?.kind === 'group' && /-(lg|md|sm)$/.test(name) && m.group.type === type;
          expect(ok, name).toBe(true);
        }
        const last = standardMatch(chain.at(-1)!);
        expect(last?.kind === 'token' && last.token.required, chain.at(-1)).toBe(true);
      }
    }
  });

  it('the required names alone map every role', () => {
    const required = STANDARD_TOKENS.filter((t) => t.required);
    const m = resolveM3Mapping(auto, new Map(required.map((t) => [t.name, t.type])));
    const names = new Set(required.map((t) => t.name));
    for (const g of [m.colorScheme, m.typography, m.shapes]) for (const n of Object.values(g)) expect(names.has(n), n).toBe(true);
    expect(Object.keys(m.colorScheme)).toHaveLength(48);
    expect(m.colorScheme.surfaceContainerHigh).toBe('color.surface.page');
    expect(m.colorScheme.outlineVariant).toBe('color.border.control');
    expect(m.colorScheme.onSurfaceVariant).toBe('color.text.default');
    expect(m.typography.displayLarge).toBe('typography.body');
    expect(m.typography.labelSmall).toBe('typography.body');
    expect(m.shapes.extraLarge).toBe('radius.control');
  });

  it("'auto' maps IZZY's names", () => {
    const m = resolveM3Mapping(auto, tokens(IZZY));
    expect(m.colorScheme.surfaceContainerHigh).toBe('color.surface.raised');
    expect(m.colorScheme.background).toBe('color.surface.page');
    expect(m.colorScheme.outline).toBe('color.border.control');
    expect(m.colorScheme.onSurfaceVariant).toBe('color.text.muted');
    expect(m.typography.displayLarge).toBe('typography.title');
    expect(m.typography.bodyMedium).toBe('typography.body');
    expect(m.shapes.extraSmall).toBe('radius.control');
    expect(m.shapes.extraLarge).toBe('radius.surface');
  });

  it('prefers the more specific name', () => {
    const m = resolveM3Mapping(auto, tokens({ ...IZZY, 'typography.body-lg': 'typography' }));
    expect(m.typography.bodyLarge).toBe('typography.body-lg');
    expect(m.typography.bodyMedium).toBe('typography.body');
  });

  it('lists every unmappable role and never falls back', () => {
    const set = { ...IZZY };
    for (const n of ['color.border.control', 'color.status.error', 'radius.control', 'radius.surface']) delete set[n];
    let err: unknown;
    try {
      resolveM3Mapping(auto, tokens(set));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(M3MappingError);
    const e = err as M3MappingError;
    expect([...e.roles].sort()).toEqual([
      'colorScheme.error', 'colorScheme.errorContainer', 'colorScheme.outline',
      'shapes.extraLarge', 'shapes.extraSmall', 'shapes.large', 'shapes.medium', 'shapes.small',
    ]);
    expect(e.message).toContain('color.status.error');
    expect(e.message).toContain('outputOptions.android');
  });

  it('an explicit map is checked', () => {
    const colorScheme = Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, 'color.text.default'])) as Record<(typeof M3_COLOR_ROLES)[number], string>;
    colorScheme.primary = 'color.missing';
    const shapes = Object.fromEntries(M3_SHAPE_ROLES.map((r) => [r, 'radius.control'])) as Record<(typeof M3_SHAPE_ROLES)[number], string>;
    shapes.small = 'color.text.default';
    let err: M3MappingError | undefined;
    try {
      resolveM3Mapping({ colorScheme, typography: 'auto', shapes }, tokens(IZZY));
    } catch (e) {
      err = e as M3MappingError;
    }
    expect(err?.roles.sort()).toEqual(['colorScheme.primary', 'shapes.small']);
  });
});
