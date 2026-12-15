// The iOS adapter's options (Plan 5 Task 1). They are split: per-app settings live in `platforms.ios.options`
// (iosOptionsSchema); token generation reads only `outputOptions.ios` (iosOutputOptionsSchema), so a home that lists
// `ios` in `outputs` without building iOS itself generates exactly what one that builds it would.
import { z } from 'zod';
import { TOKEN_NAME } from '../../core/names.js';
import { isRepoPath } from '../../core/safe-fs.js';

export interface IosOptions {
  project: string; // repo-relative, ends '.xcodeproj'
  workspace?: string; // repo-relative '.xcworkspace'; builds use it when set
  scheme: string;
  appTarget: string;
  bundleId: string;
  brand?: string; // which brand's tokens package the app links; default: the resolver's default brand (resolveIosBrand)
  catalogBuilds: { scheme: string; destination: string }[]; // every scheme and platform the String Catalog gate builds
  developerDir?: string; // absolute
  simulator: { device: string; runtime: string };
  testKit: string; // repo-relative
  snapshots: string; // repo-relative dir of reference images
  timeouts: { buildMinutes: number; testMinutes: number };
}

export interface IosOutputOptions {
  systemFontRoles: string[]; // typography token names rendered in San Francisco (.system) whatever their family
  brands?: string[]; // absent: every resolver brand
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path, without ".."' });
const withSuffix = (suffix: string) => repoPath.refine((p) => p.endsWith(suffix) && p.length > suffix.length, { message: `must end with "${suffix}"` });

/** One path segment: no '/', '\', and not '.' or '..'. A brand names a folder under tokens-dist/ios/. */
export const SEGMENT = z.string().min(1).refine((s) => !/[/\\]/.test(s) && s !== '.' && s !== '..', {
  message: 'must be one path segment: no "/", "\\", "." or ".."',
});

const minutes = z.number().int().positive();

/**
 * A value handed to xcodebuild as an option's operand (review D12): it can't start with "-", where xcodebuild would read
 * it as an option, and holds no control character. The install steps check a derived scheme with it too (review H16).
 */
export const operand = z.string().min(1).refine((s) => !s.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(s), {
  message: 'must not start with "-" or hold a control character',
});

/** Where the install puts the test kit unless `testKit` says otherwise. */
export const DEFAULT_TEST_KIT = '.izzy-ds/ios/IzzyDSTestKit';

export const iosOptionsSchema: z.ZodType<IosOptions> = z.strictObject({
  project: withSuffix('.xcodeproj'),
  workspace: withSuffix('.xcworkspace').optional(),
  scheme: operand,
  appTarget: z.string().min(1),
  bundleId: z.string().regex(/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/, { message: 'must be a reverse-DNS bundle identifier' }),
  brand: SEGMENT.optional(),
  catalogBuilds: z.array(z.strictObject({ scheme: operand, destination: operand })).min(1, {
    message: 'must list at least one scheme and destination to build',
  }),
  developerDir: z.string().refine((p) => p.startsWith('/'), { message: 'must be an absolute path' }).optional(),
  simulator: z.strictObject({ device: z.string().min(1), runtime: z.string().min(1) }).default({ device: 'iPhone 17', runtime: 'iOS 27.0' }),
  testKit: repoPath.default(DEFAULT_TEST_KIT),
  snapshots: repoPath,
  timeouts: z.strictObject({ buildMinutes: minutes, testMinutes: minutes }).default({ buildMinutes: 20, testMinutes: 60 }),
});

export const iosOutputOptionsSchema: z.ZodType<IosOutputOptions> = z.strictObject({
  systemFontRoles: z.array(z.string().regex(TOKEN_NAME, { message: 'must be a token name' })).default([]),
  brands: z
    .array(SEGMENT)
    .min(1)
    .refine((b) => new Set(b).size === b.length, { message: 'must not repeat a brand' })
    .optional(),
});
