// The project root every CLI command works in (W1 guide final check: a command run from app/src found no config). A
// global `--root <dir>` names it. Otherwise it is the nearest folder at or above the current one that holds
// .izzy-ds/config.json, never above the top of the git work tree the current folder is in (outside git, up to the
// filesystem root). A nested project wins from inside it: a config closer to the current folder is that folder's
// project. Every stored path stays relative to the root found here.
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { workTreeTop } from '../check/git.js';
import { CONFIG_PATH, ConfigError, FILE_FIELD } from '../core/config.js';
import { SET_UP_BY_HAND } from '../core/setup-guide.js';

const isFile = (file: string) => stat(file).then((s) => s.isFile(), () => false);

/**
 * `rootOption` resolved against `cwd` when given; otherwise the walk above. With no config on the walk, the
 * missing-config ConfigError names every folder searched.
 */
export async function projectRoot(cwd: string, rootOption: string | undefined): Promise<string> {
  if (rootOption !== undefined) return path.resolve(cwd, rootOption);
  let start: string;
  try {
    start = await realpath(cwd);
  } catch {
    start = path.resolve(cwd);
  }
  const top = await workTreeTop(start);
  const searched: string[] = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    searched.push(dir);
    if (await isFile(path.join(dir, CONFIG_PATH))) return dir;
    if (dir === top || path.dirname(dir) === dir) break;
  }
  throw new ConfigError(FILE_FIELD, `${CONFIG_PATH} not found (searched ${searched.join(', ')}); izzy-ds init isn't built yet: ${SET_UP_BY_HAND}`);
}
