// izzy-ds/eslint/editor (Plan 4 Task 6): the kit's ESLint packs as a flat config for editors, built when imported. The
// project's `<packageDir>/izzy-ds.eslint.config.mjs` re-exports it (Task 15). The root is found from the editor's
// working directory; the packs, plugins and parser are the project's, as in a check.
//
// Sharing a config with others (W1 Next.js run, M2). ESLint compares plugins by identity: two configs that apply to a
// file and register one namespace with different objects fail with `Cannot redefine plugin`. A plugin package has
// several such objects (eslint-plugin-jsx-a11y's module.exports is a copy of the object its own flat configs hold), and
// a shareable config may register its own wrapper (eslint-config-next registers `_interop_require_wildcard` of
// jsx-a11y). So no resolution of the plugin package can match another config; only that config's own object can:
// - the default export reuses the plugin objects the project's eslint-config-next registers, when the project has it
//   (`[...nextVitals, ...izzyDs]` loads); otherwise each pack's own flat config, as before;
// - `withConfigs(configs)` reuses whatever plugin object `configs` register under each namespace, for a config that
//   registers a shared plugin by hand (`[...hand, ...withConfigs(hand)]`).
import path from 'node:path';
import { classifyProject, readWebProject, type WebProject } from '../project.js';
import { importFromProject, ToolMissingError } from '../tools.js';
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

type Plugins = Record<string, unknown>;
const pluginsOf = (config: unknown): Plugins | null => {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
  const plugins = (config as { plugins?: unknown }).plugins;
  return plugins !== null && typeof plugins === 'object' && !Array.isArray(plugins) ? (plugins as Plugins) : null;
};

/** `kit` with each plugin namespace that `configs` (flat configs, nested arrays allowed) register taken from there. */
function sharing(kit: readonly unknown[], configs: readonly unknown[]): unknown[] {
  const registered = new Map<string, unknown>();
  for (const config of configs.flat(Infinity)) {
    for (const [namespace, plugin] of Object.entries(pluginsOf(config) ?? {})) if (!registered.has(namespace)) registered.set(namespace, plugin);
  }
  return kit.map((config) => {
    const plugins = pluginsOf(config);
    if (plugins === null) return config;
    const shared = Object.fromEntries(Object.entries(plugins).map(([namespace, own]) => [namespace, registered.has(namespace) ? registered.get(namespace) : own]));
    return { ...(config as object), plugins: shared };
  });
}

// The flat configs the project's eslint-config-next exports, resolved and loaded as the check loads a tool, so they
// are the module the project's own config imports; none when the project doesn't have it.
async function nextConfigs(p: WebProject): Promise<unknown[]> {
  try {
    const mod = await importFromProject<{ default?: unknown }>(p.dir, 'eslint-config-next', p.root);
    const configs = mod.default ?? mod;
    return Array.isArray(configs) ? configs : [];
  } catch (err) {
    if (err instanceof ToolMissingError) return [];
    throw err;
  }
}

const { root, config, found } = await editorRoot(process.cwd());
const p = await projectAt(root, config.packageDir, found);
const kit = await kitEslintConfig(p, choosePacks(p));

/** The kit's config after `configs`: each plugin namespace they register is theirs, so `[...configs, ...withConfigs(configs)]` loads. */
export function withConfigs(configs: readonly unknown[]): unknown[] {
  return sharing(kit, configs);
}

export default kit.length === 0 ? kit : sharing(kit, await nextConfigs(p));
