// Where the iOS token packages live and what they say about themselves (Plan 5 Task 2). Every reader goes through
// iosDistDir/tokensPackageDir, so a consumer reads its synced home under .izzy-ds/home/.
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../../../core/config.js';
import { OUTPUT_DIR, homeLayout } from '../../../core/layout.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import { tokenResolvers } from '../../../core/token-resolvers.js';
import { cliCommand } from '../../../lifecycle/package.js';
import { SEGMENT, type IosOptions } from '../options.js';
import { IOS_APPEARANCES, IosTokenError, type IosAppearance } from './fold.js';

export const IOS_META = 'izzy-ds-ios.json';
export const RESOLVER_FILE = 'izzy-ds.resolver.json';

export interface IosIndex { version: 1; defaultBrand: string; brands: string[] }
export interface IosMeta {
  version: 1;
  brand: string;
  appearances: IosAppearance[];
  customFontFamilies: string[];
  notProjected: { token: string; reason: string }[];
}

const indexSchema = z.strictObject({ version: z.literal(1), defaultBrand: SEGMENT, brands: z.array(SEGMENT).min(1) });
const metaSchema = z.strictObject({
  version: z.literal(1),
  brand: SEGMENT,
  appearances: z.array(z.enum(IOS_APPEARANCES as [IosAppearance, ...IosAppearance[]])),
  customFontFamilies: z.array(z.string()),
  notProjected: z.array(z.strictObject({ token: z.string(), reason: z.string() })),
});

export function iosDistDir(config: Pick<Config, 'role'>): string {
  return path.posix.join(homeLayout(config).registryRoot, OUTPUT_DIR, 'ios');
}

export function tokensPackageDir(config: Pick<Config, 'role'>, brand: string): string {
  if (!SEGMENT.safeParse(brand).success) throw new IosTokenError(undefined, `brand ${JSON.stringify(brand)} is not one path segment`);
  return `${iosDistDir(config)}/${brand}/DSTokens`;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';

function parse<T>(schema: z.ZodType<T>, text: string, file: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new IosTokenError(undefined, `${file} is not valid JSON: ${(err as Error).message}`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new IosTokenError(undefined, `${file} is invalid: ${r.error.issues[0]!.path.join('.')} ${r.error.issues[0]!.message}`);
  return r.data;
}

/** A planned file's text, else the file on disk, else null when it doesn't exist. */
async function plannedOrDisk(root: string, rel: string, planned: ReadonlyMap<string, string>): Promise<string | null> {
  const p = planned.get(rel);
  if (p !== undefined) return p;
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function indexOf(root: string, config: Pick<Config, 'role'>, planned: ReadonlyMap<string, string>): Promise<IosIndex | null> {
  const rel = `${iosDistDir(config)}/${IOS_META}`;
  const text = await plannedOrDisk(root, rel, planned);
  return text === null ? null : parse(indexSchema, text, rel);
}

export function readIosIndex(root: string, config: Pick<Config, 'role'>): Promise<IosIndex | null> {
  return indexOf(root, config, new Map());
}

export async function readIosMeta(root: string, config: Pick<Config, 'role'>, brand: string): Promise<IosMeta> {
  const rel = `${tokensPackageDir(config, brand)}/${IOS_META}`;
  let text: string;
  try {
    text = await readTextSafe(root, rel);
  } catch (err) {
    throw new IosTokenError(undefined, `can't read ${rel}: ${isMissing(err) ? 'it does not exist' : (err as Error).message}`);
  }
  return parse(metaSchema, text, rel) as IosMeta;
}

// The brand modifier of a planned resolver document: its contexts and its required default.
const plannedResolverSchema = z.object({
  modifiers: z.object({ brand: z.object({ contexts: z.record(z.string(), z.unknown()), default: z.string() }) }),
});

const OPTION = 'platforms.ios.options.brand';

/**
 * Which brand's tokens package the app links: `options.brand`, else the default brand of (a consumer) the synced
 * index, or (a home) a planned resolver, the index, or the resolver on disk. Planned files (InstallContext.plannedFiles)
 * are read before disk. The brand must be one the first of planned resolver / index lists.
 */
export async function resolveIosBrand(
  root: string,
  config: Config,
  options: Pick<IosOptions, 'brand'> | undefined,
  planned: ReadonlyMap<string, string> = new Map(),
): Promise<string> {
  const home = config.role !== 'consumer';
  let source: { brands: string[]; defaultBrand: string; where: string } | null = null;
  if (home) {
    const rel = `${homeLayout(config).tokens}/${RESOLVER_FILE}`;
    const text = planned.get(rel);
    if (text !== undefined) {
      const doc = parse(plannedResolverSchema, text, rel);
      source = { brands: Object.keys(doc.modifiers.brand.contexts), defaultBrand: doc.modifiers.brand.default, where: rel };
    }
  }
  if (source === null) {
    const index = await indexOf(root, config, planned);
    if (index !== null) source = { brands: index.brands, defaultBrand: index.defaultBrand, where: `${iosDistDir(config)}/${IOS_META}` };
  }
  if (source === null && home) {
    const set = await tokenResolvers[0]!(root, config);
    source = { brands: set.brands, defaultBrand: set.defaultPermutation.brand, where: `${homeLayout(config).tokens}/${RESOLVER_FILE}` };
  }
  if (source === null) {
    const sync = `${await cliCommand(root, config.packageDir)} sync`;
    throw new IosTokenError(undefined, `no iOS tokens index at ${iosDistDir(config)}/${IOS_META}: the home's iOS tokens are not synced; run ${sync}`);
  }
  const brand = options?.brand ?? source.defaultBrand;
  if (!source.brands.includes(brand)) {
    const fix = home ? 'add it to outputOptions.ios.brands or the resolver' : `the home generates only ${source.brands.join(', ')}`;
    throw new IosTokenError(undefined, `${OPTION} names brand ${JSON.stringify(brand)}, which ${source.where} doesn't list: ${fix}`);
  }
  return brand;
}
