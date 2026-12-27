// Example finding 2: --package-dir on a config with no packageDir key. A missing key is the default ("."), not a
// decision, so init (the wire and the setup alike) plans the edit that sets it; a key that holds another folder is
// refused with packageDirWayOut. Used by wire/wire.ts and setup.ts.
import { CONFIG_PATH } from '../core/config.js';
import { readTextOptional } from './errno.js';
import { addMember, styleOf } from './json-edit.js';
import { readJsonSpans } from './json.js';
import type { ApplyStep } from './plan/types.js';

/** The way out of a --package-dir that contradicts the config's key, naming only what works in this version. */
export const packageDirWayOut = (given: string) => `drop --package-dir, or set "packageDir" to ${JSON.stringify(given)} in ${CONFIG_PATH} yourself`;

// The config on disk and its members, or null: none, or not an object (configOnDisk parsed it).
async function configTree(root: string) {
  const text = await readTextOptional(root, CONFIG_PATH);
  const read = text === null ? null : readJsonSpans(text);
  return text === null || read === null || !read.ok || read.tree.kind !== 'object' ? null : { text, config: read.tree };
}

/** Whether the config on disk holds a packageDir key: one without it holds the default, not a decision. */
export async function namesPackageDir(root: string): Promise<boolean> {
  return (await configTree(root))?.config.members.some((m) => m.key === 'packageDir') ?? false;
}

// The integrate step that adds `"packageDir": <dir>` to a config on disk with no such key, or null (no --package-dir,
// or the key is there: then assertAgrees compares it). Its reverse takes the key out again.
export async function packageDirStep(root: string, dir: string | undefined): Promise<Extract<ApplyStep, { kind: 'integrate' }> | null> {
  if (dir === undefined) return null;
  const disk = await configTree(root);
  if (disk === null) return null;
  const { text, config } = disk;
  if (config.members.some((m) => m.key === 'packageDir')) return null;
  if (dir === '.') return null; // the default it already holds
  const after = addMember(text, config, 'packageDir', () => JSON.stringify(dir), styleOf(text, config), config.members.length);
  return {
    kind: 'integrate',
    path: CONFIG_PATH,
    before: text,
    after,
    description: `Set packageDir to ${JSON.stringify(dir)} in ${CONFIG_PATH} (--package-dir)`,
    reverse: { kind: 'json-unset', pointer: ['packageDir'], value: dir },
  };
}
