// izzy-ds/eslint/editor (Plan 4 Task 6): the kit's ESLint packs as a flat config for editors, built when imported. The
// project's `<packageDir>/izzy-ds.eslint.config.mjs` re-exports it (Task 15). The root is found from the editor's
// working directory; the packs, plugins and parser are the project's, as in a check.
import path from 'node:path';
import { classifyProject, readWebProject, type WebProject } from '../project.js';
import { editorRoot } from './editor-root.js';
import { choosePacks, kitEslintConfig } from './eslint-packs.js';

// In a project, a missing package.json is an error to fix. With no config (an editor opened outside any izzy-ds
// project) and no package.json, there is nothing to choose packs from, so the config is empty.
async function projectAt(root: string, packageDir: string, required: boolean): Promise<WebProject> {
  try {
    return await readWebProject(root, packageDir);
  } catch (err) {
    if (required || (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return { ...classifyProject({}, {}), root, dir: path.resolve(root, packageDir) };
  }
}

const { root, config, found } = await editorRoot(process.cwd());
const p = await projectAt(root, config.packageDir, found);

export default await kitEslintConfig(p, choosePacks(p));
