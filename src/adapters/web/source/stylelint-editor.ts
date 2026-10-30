// izzy-ds/stylelint/editor (Plan 4 Task 4): the kit's stylelint config for editors, built when imported. The project's
// `<packageDir>/izzy-ds.stylelint.config.mjs` re-exports it. The root is found from the editor's working directory.
import path from 'node:path';
import { CONFIG_PATH } from '../../../core/config.js';
import { homeLayout } from '../../../core/layout.js';
import { loadRegistry, REGISTRY_PATH, type Registry } from '../../../core/registry.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import { webDistDir } from '../tokens/output.js';
import { resolveFromProject } from '../tools.js';
import { editorRoot } from './editor-root.js';
import { kitStylelintConfig, projectSyntaxes, resolveOptional } from './stylelint-config.js';
import { pluginPath } from './stylelint-rules.js';

// The Tailwind theme map from <webDistDir>/themes.json; none without Tailwind or before the first build.
async function tailwindMap(root: string, file: string): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readTextSafe(root, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: not valid JSON: ${(err as Error).message}`, { cause: err });
  }
  const map: unknown = (json as { tailwind?: unknown } | null)?.tailwind;
  if (map === undefined) return {};
  if (map === null || typeof map !== 'object' || Array.isArray(map) || Object.values(map).some((v) => typeof v !== 'string')) {
    throw new Error(`${file}: "tailwind" is not a map of theme variables to token names`);
  }
  return map as Record<string, string>;
}

// In a project, a missing registry is an error to fix: run the build.
async function registryAt(registryRoot: string): Promise<Registry> {
  try {
    return await loadRegistry(registryRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new Error(`izzy-ds: no ${REGISTRY_PATH} under ${registryRoot}; run izzy-ds build`, { cause: err });
  }
}

// With a config, every tool and the registry are required. With none (an editor opened outside any izzy-ds project),
// the config holds what needs no project data, and says so once on stderr: the built-in rules, plus strict-value where
// its plugin resolves; no registry rules. Preprocessor variables are judged by the open file's own definitions only, and
// one it doesn't define is unknown, never reported: only izzy-ds check, with the run's definitions, reports those.
const { root, config, found } = await editorRoot(process.cwd());
const dir = path.resolve(root, config.packageDir);
const strictValue = 'stylelint-declaration-strict-value';
if (!found) process.stderr.write(`izzy-ds: no ${CONFIG_PATH} at or above ${root}; stylelint runs without the registry rules\n`);

export default kitStylelintConfig({
  strictValuePlugin: found ? resolveFromProject(dir, strictValue) : resolveOptional(dir, strictValue),
  izzyPlugin: pluginPath(),
  syntaxes: projectSyntaxes(dir),
  registry: found ? await registryAt(path.join(root, homeLayout(config).registryRoot)) : null,
  tailwind: await tailwindMap(root, `${webDistDir(config)}/themes.json`),
  feeds: [],
  generated: config.platforms.web?.generated ?? [],
  root,
  variables: null,
  functions: [],
});
