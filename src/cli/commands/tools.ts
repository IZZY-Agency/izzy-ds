import type { Command } from 'commander';
import { androidOptionsFrom } from '../../adapters/android/options.js';
import { ANDROID_EXTERNAL_TOOLS, fetchAndroidTools, toolsFor, type ExternalTool } from '../../adapters/android/tools.js';
import { ConfigError, loadConfig } from '../../core/config.js';

const PLATFORMS = ['android'] as const;

export interface ToolsDeps {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  write?: (text: string) => void;
  pins?: readonly ExternalTool[]; // tests only: patched copies of the pinned list
}

export function registerToolsCommand(program: Command, deps: ToolsDeps = {}): void {
  const tools = program.command('tools').description('manage the external tools izzy-ds drives');
  tools
    .command('fetch <platform>')
    .description(`download the pinned tools for a platform into the per-user cache (platforms: ${PLATFORMS.join(', ')})`)
    .option('--root <dir>', 'repository root holding .izzy-ds/config.json', '.')
    .option('--all', 'also fetch the optional packs', false)
    .action(async (platform: string, opts: { root: string; all: boolean }) => {
      if (platform !== 'android') {
        throw new Error(`unsupported platform ${JSON.stringify(platform)}; supported platforms: ${PLATFORMS.join(', ')}`);
      }
      let options = null;
      try {
        const config = await loadConfig(opts.root);
        options = config.platforms.android ? androidOptionsFrom(config) : null;
      } catch (err) {
        if (!(err instanceof ConfigError && err.field === '(file)')) throw err;
      }
      const write = deps.write ?? ((s: string) => void process.stdout.write(s));
      const results = await fetchAndroidTools({
        env: deps.env ?? process.env,
        tools: toolsFor(options, opts.all, deps.pins ?? ANDROID_EXTERNAL_TOOLS),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
      for (const r of results) write(`${r.tool.id} ${r.tool.engine} ${r.tool.version} ${r.status} ${r.path} ${r.tool.sha256}\n`);
    });
}
