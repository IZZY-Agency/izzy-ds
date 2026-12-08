// izzy-ds/stylelint/editor (Plan 4 Task 4): the kit's stylelint config for editors, built when imported. The project's
// `<packageDir>/izzy-ds.stylelint.config.mjs` re-exports it. The root is found from the editor's working directory.
import path from 'node:path';
import { CONFIG_PATH, type Config } from '../../../core/config.js';
import { homeFilesCommand, homeLayout } from '../../../core/layout.js';
import { loadRegistry, REGISTRY_PATH, type Registry } from '../../../core/registry.js';
import { readTailwindMap } from '../tokens/output.js';
import { resolveFromProject } from '../tools.js';
import { editorRoot } from './editor-root.js';
import { kitStylelintConfig, loadSyntaxes, resolveOptional } from './stylelint-config.js';
import { pluginPath } from './stylelint-rules.js';
import { runnableCli } from '../../../lifecycle/package.js';

// In a project, a missing registry is an error to fix: run the command that restores it for the role (homeFilesCommand:
// a consumer syncs its home's, PR #37 review G09). The error is printed only, in the editor, whose working folder isn't
// the reader's shell: runnableCli's form with --root, which runs from any folder (pinned2).
async function registryAt(root: string, config: Config, registryRoot: string): Promise<Registry> {
  try {
    return await loadRegistry(registryRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const cli = await runnableCli(root, config.packageDir, undefined, { selectRoot: true });
    throw new Error(`izzy-ds: no ${REGISTRY_PATH} under ${registryRoot}; run ${cli} ${homeFilesCommand(config)}`, { cause: err });
  }
}

// With a config, every tool and the registry are required. With none (an editor opened outside any izzy-ds project),
// the config holds what needs no project data, and says so once on stderr: the built-in rules, plus strict-value where
// its plugin resolves; no registry rules. Preprocessor variables are judged by the open file's own definitions only, and
// one it doesn't define is unknown, never reported: only izzy-ds check, with the run's definitions, reports those.
// Markup parses with the kit's postcss-html syntax, as in izzy-ds check: it never loads a syntax the kit didn't hand it.
const { root, config, found } = await editorRoot(process.cwd());
const dir = path.resolve(root, config.packageDir);
const strictValue = 'stylelint-declaration-strict-value';
if (!found) process.stderr.write(`izzy-ds: no ${CONFIG_PATH} at or above ${root}; stylelint runs without the registry rules\n`);

export default kitStylelintConfig({
  strictValuePlugin: found ? resolveFromProject(dir, strictValue, root) : resolveOptional(dir, strictValue, root),
  izzyPlugin: pluginPath(),
  syntaxes: await loadSyntaxes(dir, root),
  registry: found ? await registryAt(root, config, path.join(root, homeLayout(config).registryRoot)) : null,
  tailwind: await readTailwindMap(root, config),
  feeds: {},
  generated: config.platforms.web?.generated ?? [],
  root,
  variables: null,
  functions: [],
});
