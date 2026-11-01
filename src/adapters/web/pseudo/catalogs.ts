import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { BuildError } from '../../../build/build-error.js';
import type { Config } from '../../../core/config.js';
import { ConfigError } from '../../../core/config.js';
import { readTextSafe, resolveInside, UnsafePathError } from '../../../core/safe-fs.js';
import type { GeneratedFile } from '../../../core/seams.js';
import { pseudoLocaleOf, webOptionsSchema, type WebOptions } from '../options.js';
import { pseudoString } from './transform.js';

const FIELD = 'platforms.web.options.i18n.catalogs';
const PSEUDO_FIELD = 'platforms.web.options.i18n.pseudoLocale';

/** Strings transform, containers recurse, other leaves and `keep` keys stay verbatim. Key order is preserved. */
export function pseudoCatalog(json: unknown, keep: readonly string[]): unknown {
  if (typeof json === 'string') return pseudoString(json);
  if (Array.isArray(json)) return json.map((x) => pseudoCatalog(x, keep));
  if (json !== null && typeof json === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(json)) out[k] = keep.includes(k) ? v : pseudoCatalog(v, keep);
    return out;
  }
  return json;
}

const withPackageDir = (config: Config, rel: string): string =>
  config.packageDir === '.' ? rel : path.posix.join(config.packageDir, rel);

/**
 * The pseudo-locale (pseudoLocaleOf), refused with a ConfigError when it is the source locale or a configured locale:
 * its catalogs are real translations, which the generated file would replace. BCP 47 tags compare case-insensitively.
 */
export function checkedPseudoLocale(options: WebOptions, config: Config): string {
  const pseudo = pseudoLocaleOf(options, config);
  const same = (l: string) => l.toLowerCase() === pseudo.toLowerCase();
  const which = same(config.sourceLocale) ? 'the source locale' : config.locales.some(same) ? 'a configured locale' : null;
  if (which === null) return pseudo;
  const named = options.i18n.pseudoLocale === null ? `the default pseudo-locale ${pseudo}` : pseudo;
  throw new ConfigError(PSEUDO_FIELD, `${named} is ${which}; its catalogs are real translations. Set i18n.pseudoLocale to a tag that isn't in sourceLocale or locales (such as en-XA)`);
}

/**
 * One path as a case-insensitive or Unicode-normalising filesystem (APFS and NTFS by default) sees it, as runBuild
 * compares generated paths (src/build/run-build.ts): `src/i18n/FR.json` and `src/i18n/fr.json` are one file there.
 */
export const fold = (p: string) => p.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');

const GENERATOR = 'web-pseudo-locale';
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;

// Whether `file` exists and its real path is outside the repo.
async function leadsOutside(root: string, file: string): Promise<boolean> {
  try {
    const rel = path.relative(await realpath(root), await realpath(path.join(root, file)));
    return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  } catch {
    return false;
  }
}

// `file`'s real path inside the repo (its symlinks, and its folders' symlinks, followed; a missing tail kept), folded;
// 'outside' when it leads out of the repo. One izzy-ds can't resolve (a dangling link, a loop) is refused: where a
// write to the destination would land relative to it can't be checked.
async function realKey(root: string, file: string, what: string): Promise<string | 'outside'> {
  try {
    return fold(await resolveInside(root, file));
  } catch (err) {
    if (!(err instanceof UnsafePathError)) throw err;
    if (await leadsOutside(root, file)) return 'outside';
    throw new BuildError(`izzy-ds can't resolve the ${what} ${file} inside the repo (${err.message}), so it can't tell whether the pseudo-locale would overwrite it`, {
      generator: GENERATOR, path: file,
    });
  }
}

// Whether the entry at `file` is itself a symlink (never what it points to).
async function isLink(root: string, file: string): Promise<boolean> {
  try {
    return (await lstat(path.join(root, file))).isSymbolicLink();
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return false;
    throw err;
  }
}

/**
 * The pseudo-locale file of each source catalog. Before anything is read, every destination is refused (BuildError)
 * that would replace a real catalog: one whose path is a catalog's (after the case fold), one that is itself a symlink,
 * and one whose real path is a catalog's real path (a catalog, or a folder above it, linked to the destination).
 */
export async function pseudoFiles(root: string, config: Config): Promise<GeneratedFile[]> {
  const web = config.platforms.web;
  if (!web) return [];
  const options = webOptionsSchema.parse(web.options ?? {});
  if (options.i18n.catalogs.length === 0) return [];
  const pseudo = checkedPseudoLocale(options, config);
  // Every real catalog: each catalog path for the source locale (the generator's inputs) and for every locale.
  const real = new Map<string, string>();
  for (const catalog of options.i18n.catalogs) {
    for (const locale of [config.sourceLocale, ...config.locales]) {
      const file = withPackageDir(config, catalog.path.replaceAll('{locale}', locale));
      if (!real.has(fold(file))) real.set(fold(file), file);
    }
  }
  const pairs = options.i18n.catalogs.map((catalog) => ({
    catalog,
    source: withPackageDir(config, catalog.path.replaceAll('{locale}', config.sourceLocale)),
    destination: withPackageDir(config, catalog.path.replaceAll('{locale}', pseudo)),
  }));
  const refuse = (source: string, destination: string, why: string) =>
    new BuildError(`the ${pseudo} pseudo-locale of ${source} would be written to ${destination}, ${why}; change ${FIELD} so no catalog path is another's pseudo-locale path`, {
      generator: GENERATOR, path: destination,
    });
  for (const { source, destination } of pairs) {
    const clash = real.get(fold(destination));
    if (clash !== undefined) throw refuse(source, destination, `which is the catalog ${clash}`);
  }
  // The same by real path: a write lands where the destination's links lead, which may be a catalog's bytes. A catalog
  // that leads out of the repo is none a destination can reach (one that leads out is refused below).
  const realCatalogs = new Map<string, string>();
  for (const file of real.values()) {
    const key = await realKey(root, file, 'catalog');
    if (key !== 'outside' && !realCatalogs.has(key)) realCatalogs.set(key, file);
  }
  for (const { source, destination } of pairs) {
    if (await isLink(root, destination)) {
      throw new BuildError(`the ${pseudo} pseudo-locale of ${source} would be written to ${destination}, which is a symlink; izzy-ds never writes a generated file through one. Remove the link`, {
        generator: GENERATOR, path: destination,
      });
    }
    const key = await realKey(root, destination, 'pseudo-locale file');
    if (key === 'outside') throw refuse(source, destination, 'which leads out of the repo');
    const clash = realCatalogs.get(key);
    if (clash !== undefined) throw refuse(source, destination, `which is the catalog ${clash} by its real path (a symlink leads there)`);
  }
  const files: GeneratedFile[] = [];
  for (const { catalog, source, destination } of pairs) {
    let text: string;
    try {
      text = await readTextSafe(root, source);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ConfigError(FIELD, `source catalog ${source} does not exist`);
      }
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ConfigError(FIELD, `source catalog ${source} is not valid JSON`);
    }
    files.push({ path: destination, contents: JSON.stringify(pseudoCatalog(json, catalog.keep), null, 2) + '\n' });
  }
  return files;
}
