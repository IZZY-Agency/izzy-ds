// The project an editor-loaded kit config belongs to (Plan 4 Tasks 4 and 6). An editor may start in the repo root or
// in packageDir, so the root is the nearest directory at or above it that holds .izzy-ds/config.json.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_PATH, loadConfig, parseConfig, type Config } from '../../../core/config.js';
import { readTextSafe } from '../../../core/safe-fs.js';

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

// A prefix as `init` derives one from the project name (spec §5.4, Plan 3): lowercased, non-alphanumerics removed, and
// here also leading digits, which the prefix grammar refuses.
const asPrefix = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^\d+/, '');

// The package.json name without its scope, else the directory name; the kit's own name when neither gives a prefix.
async function projectPrefix(dir: string): Promise<string> {
  let name: unknown;
  try {
    name = (JSON.parse(await readTextSafe(dir, 'package.json')) as { name?: unknown } | null)?.name;
  } catch {
    name = undefined; // no package.json, or not JSON
  }
  const candidates = [typeof name === 'string' ? name.replace(/^@[^/]*\//, '') : '', path.basename(dir), 'izzy-ds'];
  return candidates.map(asPrefix).find((p) => p !== '')!;
}

/**
 * The config of a directory that has none: Plan 0's schema defaults (packageDir '.', no platforms, no outputs, no
 * global styles) plus the fields the schema requires and can't default. The directory is a home (its own registry
 * root); the prefix comes from the project name; the locale is BCP 47 'und' (undetermined); the accessibility level is
 * the lower one, 'AA'; and the core level is 'observe', which blocks nothing.
 */
async function fallbackConfig(dir: string): Promise<Config> {
  return parseConfig(
    JSON.stringify({
      version: 1,
      role: 'home',
      prefix: await projectPrefix(dir),
      sourceLocale: 'und',
      locales: ['und'],
      a11yLevel: 'AA',
      core: { level: 'observe' },
    }),
  );
}

/**
 * The nearest directory at or above `cwd` holding .izzy-ds/config.json, with its config (`found`). With none, `cwd`
 * itself, with the schema-valid fallback config (packageDir '.').
 */
export async function editorRoot(cwd: string): Promise<{ root: string; config: Config; found: boolean }> {
  const start = path.resolve(cwd);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (await isFile(path.join(dir, CONFIG_PATH))) return { root: dir, config: await loadConfig(dir), found: true };
    if (path.dirname(dir) === dir) return { root: start, config: await fallbackConfig(start), found: false };
  }
}
