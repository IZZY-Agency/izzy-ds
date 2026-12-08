// `izzy-ds [--root <dir>] tools fetch <platform> [--all]`: downloads the pinned tools of a platform into the per-user
// cache. The project is found the way every command finds it (the global --root, else project-root.ts's walk); with no
// config, or no android platform in it, the required tools are fetched, and the first line says which case it was.
import path from 'node:path';
import type { Command } from 'commander';
import { androidOptionsFrom, type AndroidOptions } from '../../adapters/android/options.js';
import { ANDROID_EXTERNAL_TOOLS, fetchAndroidTools, toolsFor, type ExternalTool } from '../../adapters/android/tools.js';
import { CONFIG_PATH, ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { projectRoot } from '../project-root.js';

const PLATFORMS = ['android'] as const;

export interface ToolsDeps {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  write?: (text: string) => void;
  pins?: readonly ExternalTool[]; // tests only: patched copies of the pinned list
  cwd?: string; // tests only: the folder the command runs from
}

const noConfig = (err: unknown): boolean => err instanceof ConfigError && err.field === FILE_FIELD;

export function registerToolsCommand(program: Command, deps: ToolsDeps = {}): void {
  const tools = program.command('tools').description('manage the external tools izzy-ds drives');
  tools
    .command('fetch <platform>')
    .description(`download the pinned tools for a platform into the per-user cache (platforms: ${PLATFORMS.join(', ')})`)
    .option('--all', 'also fetch the optional packs', false)
    .action(async (platform: string, opts: { all: boolean }, command: Command) => {
      if (platform !== 'android') {
        throw new Error(`unsupported platform ${JSON.stringify(platform)}; supported platforms: ${PLATFORMS.join(', ')}`);
      }
      const write = deps.write ?? ((s: string) => void process.stdout.write(s));
      const rootOption = (command.optsWithGlobals() as { root?: string }).root;
      const cwd = deps.cwd ?? process.cwd();
      let options: AndroidOptions | null = null;
      let found: string;
      try {
        const root = await projectRoot(cwd, rootOption);
        const config = await loadConfig(root);
        const file = path.join(root, CONFIG_PATH);
        if (config.platforms.android) {
          options = androidOptionsFrom(config);
          found = `config: ${file} (android; optional packs ${options.composeRules ? 'on' : 'off'})`;
        } else {
          found = `config: ${file} has no android platform; required tools only`;
        }
      } catch (err) {
        if (!noConfig(err)) throw err;
        found = `config: none found${rootOption === undefined ? '' : ` at ${path.resolve(cwd, rootOption)}`}; required tools only`;
      }
      write(`${found}${opts.all ? ' (--all: every tool)' : ''}\n`);
      await fetchAndroidTools({
        env: deps.env ?? process.env,
        tools: toolsFor(options, opts.all, deps.pins ?? ANDROID_EXTERNAL_TOOLS),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        onTool: (r) => write(`${r.tool.id} ${r.tool.engine} ${r.tool.version} ${r.status} ${r.path} ${r.tool.sha256}\n`),
      });
    });
}
