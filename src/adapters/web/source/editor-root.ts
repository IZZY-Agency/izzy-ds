// The project an editor-loaded kit config belongs to (Plan 4 Tasks 4 and 6). An editor may start in the repo root or
// in packageDir, so the root is the nearest directory at or above it that holds .izzy-ds/config.json.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_PATH, loadConfig, type Config } from '../../../core/config.js';

// No config at or above the directory: the directory is the root and the package directory. Only `role`, `packageDir`
// and `platforms` are meant to be read from this placeholder; it names no prefix and no locale.
const noConfig = (): Config => ({
  version: 1,
  role: 'home',
  prefix: '',
  sourceLocale: '',
  locales: [],
  a11yLevel: 'AA',
  core: { level: 'observe', gaps: [] },
  platforms: {},
  outputs: [],
  outputOptions: {},
  packageDir: '.',
  globalStyles: [],
  levelChanges: [],
});

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** The nearest directory at or above `cwd` holding .izzy-ds/config.json, with its config; none → `cwd`, packageDir '.'. */
export async function editorRoot(cwd: string): Promise<{ root: string; config: Config }> {
  const start = path.resolve(cwd);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (await isFile(path.join(dir, CONFIG_PATH))) return { root: dir, config: await loadConfig(dir) };
    if (path.dirname(dir) === dir) return { root: start, config: noConfig() };
  }
}
