// Android adapter options (Plan 6 Task 1). Split: `outputOptions.android` configures token generation in a home;
// `platforms.android.options` holds per-app settings.
import { posix } from 'node:path';
import { z, type ZodType } from 'zod';
import { ConfigError, type Config } from '../../core/config.js';
import { kotlinIdentifier } from '../../core/escape.js';
import { OUTPUT_DIR, homeLayout } from '../../core/layout.js';
import { isRepoPath } from '../../core/safe-fs.js';
import {
  M3_COLOR_ROLES,
  M3_SHAPE_ROLES,
  M3_TYPE_ROLES,
  type M3ColorRole,
  type M3ShapeRole,
  type M3TypeRole,
  type RoleMap,
} from './m3-roles.js';

export interface AndroidOutputOptions {
  packageName: string;
  colorScheme: RoleMap<M3ColorRole>;
  typography: RoleMap<M3TypeRole>;
  shapes: RoleMap<M3ShapeRole>;
  brands?: string[];
  prAppearances: string[];
  appearanceMode: Record<string, 'light' | 'dark'>;
  spGroups: string[];
}
/** The action's `cache-provider`: `basic` is its MIT part, `enhanced` a component under Gradle's own terms (issue #189). */
export const GRADLE_CACHES = ['basic', 'enhanced'] as const;
export type GradleCache = (typeof GRADLE_CACHES)[number];
export interface AndroidOptions {
  gradleRoot: string;
  module: string;
  variant: string;
  brands?: string[];
  composeRules: boolean;
  composeLints: boolean;
  a11yFailOn: 'error' | 'warning';
  /** The setup-gradle cache that the installer writes into the CI workflow (workflow.ts): no check reads it. */
  gradleCache: GradleCache;
  javaHome?: string;
  timeouts: { detektSeconds: number; gradleMinutes: number };
}

export const ANDROID_DIST = posix.join(OUTPUT_DIR, 'android');
export function androidDistDir(config: Pick<Config, 'role'>): string {
  return posix.join(homeLayout(config).registryRoot, ANDROID_DIST);
}

// 'auto', or an object naming every role. Checked by hand so a missing role is reported at its own path
// (`colorScheme.surfaceDim`) rather than as an opaque union failure.
function roleMap<R extends string>(roles: readonly R[]): ZodType<RoleMap<R>> {
  const object = z.strictObject(Object.fromEntries(roles.map((r) => [r, z.string().min(1)])) as Record<R, z.ZodString>);
  return z
    .unknown()
    .transform((value, ctx): RoleMap<R> => {
      if (value === 'auto') return 'auto';
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        ctx.addIssue({ code: 'custom', path: [], message: 'must be "auto" or a map that names every role' });
        return z.NEVER;
      }
      const missing = roles.filter((r) => !Object.hasOwn(value, r));
      if (missing.length > 0) {
        ctx.addIssue({ code: 'custom', path: [], message: `an explicit map must name every role (or use "auto"); missing: ${missing.join(', ')}` });
        return z.NEVER;
      }
      const result = object.safeParse(value);
      if (!result.success) {
        for (const issue of result.error.issues) {
          if (issue.code === 'unrecognized_keys') {
            for (const key of issue.keys) ctx.addIssue({ code: 'custom', path: [...issue.path, key], message: `unknown key ${JSON.stringify(key)}` });
          } else ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
        }
        return z.NEVER;
      }
      return result.data as Record<R, string>;
    })
    .default('auto');
}

const brandList = z
  .array(z.string().min(1))
  .min(1)
  .superRefine((xs, ctx) => {
    xs.forEach((x, i) => {
      if (xs.indexOf(x) !== i) ctx.addIssue({ code: 'custom', path: [i], message: `duplicate value ${JSON.stringify(x)}` });
    });
  });

const packageName = z.string().refine(
  (p) =>
    p.split('.').every((seg) => {
      if (!/^[a-z][a-z0-9_]*$/.test(seg)) return false;
      try {
        return kotlinIdentifier(seg) === seg; // a hard keyword comes back backticked
      } catch {
        return false;
      }
    }),
  { message: 'must be dot-separated segments matching /^[a-z][a-z0-9_]*$/ that are not Kotlin keywords' },
);

export const androidOutputOptionsSchema = z.strictObject({
  packageName: packageName.default('agency.izzy.ds.tokens'),
  colorScheme: roleMap(M3_COLOR_ROLES),
  typography: roleMap(M3_TYPE_ROLES),
  shapes: roleMap(M3_SHAPE_ROLES),
  brands: brandList.optional(),
  prAppearances: z.array(z.string().min(1)).default(['light', 'dark']),
  appearanceMode: z
    .record(z.string().min(1), z.enum(['light', 'dark']))
    .default({ light: 'light', dark: 'dark', 'high-contrast': 'light', 'dark-high-contrast': 'dark' }),
  // Compose takes letter spacing only as a TextUnit, so `letter-spacing.*` dimensions are sp too (ruling 2026-12-08).
  spGroups: z.array(z.string().min(1)).default(['font', 'letter-spacing']),
}) satisfies ZodType<AndroidOutputOptions>;

const positiveInt = z.number().int().positive();
export const androidOptionsSchema = z.strictObject({
  gradleRoot: z
    .string()
    .superRefine((p, ctx) => {
      if (p === '.' || isRepoPath(p)) return;
      // stored paths are canonical, so a harmless spelling is refused with the form to write, never normalised
      let canonical = p.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
      if (canonical === '') canonical = '.';
      const message =
        canonical !== p && (canonical === '.' || isRepoPath(canonical))
          ? `write ${JSON.stringify(canonical)}: stored paths are canonical (no leading "./", no trailing "/")`
          : 'must be "." or a canonical repo-relative POSIX directory such as "android" (no "./", "..", "\\" or trailing "/")';
      ctx.addIssue({ code: 'custom', message });
    })
    .default('.'),
  module: z.string().min(1).default(':app'),
  variant: z.string().min(1).default('debug'),
  brands: brandList.optional(),
  composeRules: z.boolean().default(false),
  composeLints: z.boolean().default(false),
  a11yFailOn: z.enum(['error', 'warning']).default('warning'),
  gradleCache: z.enum(GRADLE_CACHES).default('basic'),
  javaHome: z.string().min(1).optional(),
  timeouts: z
    .strictObject({ detektSeconds: positiveInt.default(120), gradleMinutes: positiveInt.default(45) })
    .prefault({}),
}) satisfies ZodType<AndroidOptions>;

function parseOrThrow<T>(schema: ZodType<T>, input: unknown, prefix: string): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const path = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0]!] : issue.path;
  const message = issue.code === 'unrecognized_keys' ? `unknown key ${JSON.stringify(issue.keys[0])}` : issue.message;
  throw new ConfigError([prefix, ...path.map(String)].join('.'), message);
}

export function androidOptionsFrom(config: Config): AndroidOptions {
  return parseOrThrow(androidOptionsSchema, config.platforms.android?.options ?? {}, 'platforms.android.options');
}
export function androidOutputOptionsFrom(config: Config): AndroidOutputOptions {
  return parseOrThrow(androidOutputOptionsSchema, config.outputOptions.android ?? {}, 'outputOptions.android');
}
