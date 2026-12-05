// The project root every CLI command works in (W1 guide final check: a command run from app/src found no config). A
// global `--root <dir>` names it. Otherwise it is the nearest folder at or above the current one that holds
// .izzy-ds/config.json, never above the top of the git work tree the current folder is in (outside git, up to the
// filesystem root). A nested project wins from inside it: a config closer to the current folder is that folder's
// project. Every stored path stays relative to the root found here. The current folder, each folder above it and the
// work tree's top are compared as real paths (PR #15 Codex review: a top git spelled in another case never matched, and
// the walk went on to a parent project's config); a top that can't be resolved, or that isn't above the current
// folder, stops the command: the walk never goes on without its boundary.
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { GitError, workTreeTop } from '../check/git.js';
import { CONFIG_PATH, ConfigError, FILE_FIELD } from '../core/config.js';
import { setUpWithInit } from '../core/setup-guide.js';

const isFile = (file: string) => stat(file).then((s) => s.isFile(), () => false);
const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/**
 * `rootOption` resolved against `cwd` when given; otherwise the walk above. With no config on the walk, the
 * missing-config ConfigError names every folder searched. `marks`: the files that make a folder a project root (remove
 * also takes a checkout wire set up before the config exists, by its manifest: review 1, R12); the nearest folder holding
 * any of them wins, inside the same boundary.
 */
export async function projectRoot(cwd: string, rootOption: string | undefined, marks: readonly string[] = [CONFIG_PATH]): Promise<string> {
  if (rootOption !== undefined) return path.resolve(cwd, rootOption);
  let start: string;
  try {
    start = await realpath(cwd);
  } catch {
    start = path.resolve(cwd);
  }
  const top = await workTreeTop(start);
  if (top !== null && !within(top, start)) {
    throw new GitError(`${start} is outside git's work tree ${top}, so izzy-ds can't tell where the project ends`);
  }
  const searched: string[] = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    searched.push(dir);
    for (const mark of marks) if (await isFile(path.join(dir, mark))) return dir;
    if (dir === top || path.dirname(dir) === dir) break;
  }
  throw new ConfigError(FILE_FIELD, `${CONFIG_PATH} not found (searched ${searched.join(', ')}); ${await setUpWithInit(start)}`);
}
