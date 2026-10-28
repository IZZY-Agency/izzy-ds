import path from 'node:path';
import type { Config } from '../../../core/config.js';
import { ConfigError } from '../../../core/config.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { GeneratedFile } from '../../../core/seams.js';
import { pseudoLocaleOf, webOptionsSchema } from '../options.js';
import { pseudoString } from './transform.js';

const FIELD = 'platforms.web.options.i18n.catalogs';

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

export async function pseudoFiles(root: string, config: Config): Promise<GeneratedFile[]> {
  const web = config.platforms.web;
  if (!web) return [];
  const options = webOptionsSchema.parse(web.options ?? {});
  const pseudo = pseudoLocaleOf(options, config);
  const files: GeneratedFile[] = [];
  for (const catalog of options.i18n.catalogs) {
    const source = withPackageDir(config, catalog.path.replaceAll('{locale}', config.sourceLocale));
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
    files.push({
      path: withPackageDir(config, catalog.path.replaceAll('{locale}', pseudo)),
      contents: JSON.stringify(pseudoCatalog(json, catalog.keep), null, 2) + '\n',
    });
  }
  return files;
}
