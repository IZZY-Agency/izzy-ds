import path from 'node:path';
import { BuildError } from '../../../build/build-error.js';
import type { Config } from '../../../core/config.js';
import { ConfigError } from '../../../core/config.js';
import { readTextSafe } from '../../../core/safe-fs.js';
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

// One path as a case-insensitive or Unicode-normalising filesystem (APFS and NTFS by default) sees it, as runBuild
// compares generated paths (src/build/run-build.ts): `src/i18n/FR.json` and `src/i18n/fr.json` are one file there.
const fold = (p: string) => p.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');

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
  const files: GeneratedFile[] = [];
  for (const catalog of options.i18n.catalogs) {
    const source = withPackageDir(config, catalog.path.replaceAll('{locale}', config.sourceLocale));
    const destination = withPackageDir(config, catalog.path.replaceAll('{locale}', pseudo));
    const clash = real.get(fold(destination));
    if (clash !== undefined) {
      throw new BuildError(
        `the ${pseudo} pseudo-locale of ${source} would be written to ${destination}, which is the catalog ${clash}; ` +
          `change ${FIELD} so no catalog path is another's pseudo-locale path`,
        { generator: 'web-pseudo-locale', path: destination },
      );
    }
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
