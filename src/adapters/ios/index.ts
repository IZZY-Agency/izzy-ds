// The iOS (SwiftUI) adapter (Plan 5 Task 11): detection (Task 1), token output (Task 2), the source stage (Tasks 5, 6),
// the rendered stage (Task 8), the read-only adoption scan (Task 9) and the install steps (Task 10). Each method hands its
// task's function the real dependencies (defaultIosDeps). This module only exports: src/adapters/index.ts lists the
// adapter, and src/core/trust-executables.ts lists its trust resolver (trust.ts).
import { defineAdapter } from '../../core/adapter.js';
import { loadConfig } from '../../core/config.js';
import { defaultIosDeps } from './deps.js';
import { detectIos } from './detect.js';
import { iosInstallSteps } from './install/steps.js';
import { iosOptionsSchema, iosOutputOptionsSchema, type IosOptions } from './options.js';
import { runIosRendered } from './rendered/run-rendered.js';
import { scanIos } from './scan.js';
import { runIosSource } from './source/run-source.js';
import { iosTokenUsage } from './source/token-usage.js';
import { iosToolVersions } from './toolchain.js';
import { iosTokenOutput } from './tokens/output.js';

/** The test kit `platforms.ios.options` names, when the config loads and the options parse; else undefined (the default). */
async function configuredTestKit(root: string): Promise<string | undefined> {
  try {
    const parsed = iosOptionsSchema.safeParse((await loadConfig(root)).platforms.ios?.options ?? null);
    return parsed.success ? parsed.data.testKit : undefined;
  } catch {
    return undefined; // no config, or one that doesn't load: the check reports that itself
  }
}

export const iosAdapter = defineAdapter<IosOptions>({
  platform: 'ios',
  optionsSchema: iosOptionsSchema,
  outputOptionsSchema: iosOutputOptionsSchema,
  hosts: ['darwin'],
  tokenOutput: iosTokenOutput,
  detect: detectIos,
  // only the tools compat.json pins: runCheck makes any other key an error that stops the platform (src/check/run.ts
  // compareCompat), and Xcode stays out of compat.json on purpose (its snapshot pin is PINNED_XCODE; Task 11 real run)
  toolVersions: async (root) => {
    const { xcode: _xcode, ...pinned } = await iosToolVersions(root, defaultIosDeps(), await configuredTestKit(root));
    return pinned;
  },
  run: (ctx, stage) => (stage === 'source' ? runIosSource(ctx, defaultIosDeps()) : runIosRendered(ctx, defaultIosDeps())),
  tokenUsage: (ctx, files) => iosTokenUsage(ctx, files, defaultIosDeps()),
  // spec §7.1: Swift import closures aren't resolved in v1, so every iOS file's closure is unknown
  dependencies: async () => null,
  scan: (root) => scanIos(root, defaultIosDeps()),
  installSteps: (ctx) => iosInstallSteps(ctx, defaultIosDeps()),
});
