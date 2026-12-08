// Material 3 roles and the 'auto' mapping from the kit's standard token names (Plan 6 Task 1).
// Role lists come from material3-android-1.4.0-sources.jar: ColorScheme.kt `lightColorScheme(...)`, and the public
// constructors of `Typography(...)` and `Shapes(...)`.
import type { DtcgType } from '../../core/names.js';

export const M3_COLOR_ROLES = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer', 'inversePrimary',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'background', 'onBackground', 'surface', 'onSurface', 'surfaceVariant', 'onSurfaceVariant', 'surfaceTint',
  'inverseSurface', 'inverseOnSurface',
  'error', 'onError', 'errorContainer', 'onErrorContainer',
  'outline', 'outlineVariant', 'scrim',
  'surfaceBright', 'surfaceDim', 'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest',
  'surfaceContainerLow', 'surfaceContainerLowest',
  'primaryFixed', 'primaryFixedDim', 'onPrimaryFixed', 'onPrimaryFixedVariant',
  'secondaryFixed', 'secondaryFixedDim', 'onSecondaryFixed', 'onSecondaryFixedVariant',
  'tertiaryFixed', 'tertiaryFixedDim', 'onTertiaryFixed', 'onTertiaryFixedVariant',
] as const;
export const M3_TYPE_ROLES = [
  'displayLarge', 'displayMedium', 'displaySmall',
  'headlineLarge', 'headlineMedium', 'headlineSmall',
  'titleLarge', 'titleMedium', 'titleSmall',
  'bodyLarge', 'bodyMedium', 'bodySmall',
  'labelLarge', 'labelMedium', 'labelSmall',
] as const;
export const M3_SHAPE_ROLES = ['extraSmall', 'small', 'medium', 'large', 'extraLarge'] as const;

export type M3ColorRole = (typeof M3_COLOR_ROLES)[number];
export type M3TypeRole = (typeof M3_TYPE_ROLES)[number];
export type M3ShapeRole = (typeof M3_SHAPE_ROLES)[number];
export type RoleMap<R extends string> = 'auto' | Record<R, string>;
export interface M3Mapping {
  colorScheme: Record<M3ColorRole, string>;
  typography: Record<M3TypeRole, string>;
  shapes: Record<M3ShapeRole, string>;
}

const PRIMARY = ['color.action.primary'];
const SECONDARY = ['color.action.secondary', 'color.action.primary'];
const TERTIARY = ['color.action.tertiary', 'color.action.primary'];
const ON_ACTION = ['color.text.on-action'];
const SURFACE = ['color.surface.default', 'color.surface.page'];
const RAISED = ['color.surface.raised', 'color.surface.default', 'color.surface.page'];
const TEXT = ['color.text.default'];

const COLOR_SOURCES: Record<M3ColorRole, readonly string[]> = {
  primary: PRIMARY, primaryFixed: PRIMARY, primaryFixedDim: PRIMARY, inversePrimary: PRIMARY, surfaceTint: PRIMARY,
  secondary: SECONDARY, secondaryFixed: SECONDARY, secondaryFixedDim: SECONDARY,
  tertiary: TERTIARY, tertiaryFixed: TERTIARY, tertiaryFixedDim: TERTIARY,
  onPrimary: ON_ACTION, onSecondary: ON_ACTION, onTertiary: ON_ACTION,
  onPrimaryFixed: ON_ACTION, onSecondaryFixed: ON_ACTION, onTertiaryFixed: ON_ACTION,
  onPrimaryFixedVariant: ON_ACTION, onSecondaryFixedVariant: ON_ACTION, onTertiaryFixedVariant: ON_ACTION,
  onError: ON_ACTION, onErrorContainer: ON_ACTION,
  background: SURFACE, surface: SURFACE, surfaceDim: SURFACE, surfaceBright: SURFACE,
  surfaceContainerLowest: SURFACE, surfaceContainerLow: SURFACE, inverseOnSurface: SURFACE, scrim: SURFACE,
  surfaceContainer: RAISED, surfaceContainerHigh: RAISED, surfaceContainerHighest: RAISED, surfaceVariant: RAISED,
  primaryContainer: RAISED, secondaryContainer: RAISED, tertiaryContainer: RAISED,
  onBackground: TEXT, onSurface: TEXT, inverseSurface: TEXT,
  onPrimaryContainer: TEXT, onSecondaryContainer: TEXT, onTertiaryContainer: TEXT,
  onSurfaceVariant: ['color.text.muted', 'color.text.default'],
  outline: ['color.border.control'],
  outlineVariant: ['color.border.divider', 'color.border.default', 'color.border.control'],
  error: ['color.status.error'], errorContainer: ['color.status.error'],
};

const TYPE_CHAINS: Record<string, readonly string[]> = {
  display: ['display', 'headline', 'title', 'body'],
  headline: ['headline', 'title', 'body'],
  title: ['title', 'body'],
  body: ['body'],
  label: ['label', 'body'],
};
const SIZES = { Large: 'lg', Medium: 'md', Small: 'sm' } as const;

function typeSources(): Record<M3TypeRole, readonly string[]> {
  const out = {} as Record<M3TypeRole, readonly string[]>;
  for (const role of M3_TYPE_ROLES) {
    const m = /^([a-z]+)(Large|Medium|Small)$/.exec(role)!;
    const size = SIZES[m[2] as keyof typeof SIZES];
    out[role] = TYPE_CHAINS[m[1]!]!.flatMap((n) => [`typography.${n}-${size}`, `typography.${n}`]);
  }
  return out;
}

export const M3_AUTO_SOURCES: {
  colorScheme: Record<M3ColorRole, readonly string[]>;
  typography: Record<M3TypeRole, readonly string[]>;
  shapes: Record<M3ShapeRole, readonly string[]>;
} = {
  colorScheme: COLOR_SOURCES,
  typography: typeSources(),
  shapes: {
    extraSmall: ['radius.xs', 'radius.control'],
    small: ['radius.sm', 'radius.control'],
    medium: ['radius.md', 'radius.surface', 'radius.control'],
    large: ['radius.lg', 'radius.surface', 'radius.control'],
    extraLarge: ['radius.xl', 'radius.surface', 'radius.control'],
  },
};

export class M3MappingError extends Error {
  readonly roles: string[];
  constructor(roles: string[], message: string) {
    super(message);
    this.name = 'M3MappingError';
    this.roles = roles;
  }
}

const TYPE_OF = { colorScheme: 'color', typography: 'typography', shapes: 'dimension' } as const satisfies Record<string, DtcgType>;

export function resolveM3Mapping(
  maps: { colorScheme: RoleMap<M3ColorRole>; typography: RoleMap<M3TypeRole>; shapes: RoleMap<M3ShapeRole> },
  uiTokens: ReadonlyMap<string, DtcgType>,
): M3Mapping {
  const problems: string[] = [];
  const roles: string[] = [];
  const resolve = <R extends string>(group: keyof typeof TYPE_OF, roleList: readonly R[], map: RoleMap<R>): Record<R, string> => {
    const want = TYPE_OF[group];
    const out = {} as Record<R, string>;
    for (const role of roleList) {
      const key = `${group}.${role}`;
      if (map === 'auto') {
        const tried = (M3_AUTO_SOURCES[group] as Record<string, readonly string[]>)[role]!;
        const hit = tried.find((n) => uiTokens.get(n) === want);
        if (hit === undefined) {
          roles.push(key);
          problems.push(`${key}: no UI token of type ${want} among ${tried.join(', ')}`);
        } else out[role] = hit;
      } else {
        const name = map[role];
        const type = uiTokens.get(name);
        if (type === undefined) {
          roles.push(key);
          problems.push(`${key}: ${name} is not a UI token`);
        } else if (type !== want) {
          roles.push(key);
          problems.push(`${key}: ${name} has type ${type}, expected ${want}`);
        } else out[role] = name;
      }
    }
    return out;
  };
  const colorScheme = resolve('colorScheme', M3_COLOR_ROLES, maps.colorScheme);
  const typography = resolve('typography', M3_TYPE_ROLES, maps.typography);
  const shapes = resolve('shapes', M3_SHAPE_ROLES, maps.shapes);
  if (roles.length > 0) {
    throw new M3MappingError(
      roles,
      `${roles.length} Material 3 role(s) cannot be mapped to a token:\n  ${problems.join('\n  ')}\n` +
        'Add the missing standard tokens, or map these roles explicitly in outputOptions.android ' +
        '(colorScheme, typography, shapes). generate never falls back to Material defaults.',
    );
  }
  return { colorScheme, typography, shapes };
}
