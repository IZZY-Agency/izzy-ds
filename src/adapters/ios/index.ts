// The iOS (SwiftUI) adapter (Plan 5 Task 11): detection (Task 1), token output (Task 2), the source stage (Tasks 5, 6),
// the rendered stage (Task 8), the read-only adoption scan (Task 9) and the install steps (Task 10). Each method hands its
// task's function the real dependencies (defaultIosDeps). This module only exports: src/adapters/index.ts lists the
// adapter, and src/core/trust-executables.ts lists its trust resolver (trust.ts).
import { realpath } from 'node:fs/promises';
import { ToolRefusals } from '../../check/tool-refusals.js';
import { defineAdapter } from '../../core/adapter.js';
import { loadConfig } from '../../core/config.js';
import { defaultIosDeps, type IosDeps } from './deps.js';
import { detectIos } from './detect.js';
import { iosInstallSteps } from './install/steps.js';
import { iosOptionsSchema, iosOutputOptionsSchema, type IosOptions } from './options.js';
import { iosExceptionRules } from './rendered/exception-rules.js';
import { runIosRendered } from './rendered/run-rendered.js';
import { scanIos } from './scan.js';
import { swiftForTools } from './source/files.js';
import { iosLeftOut, iosLinkUnits, runIosSource } from './source/run-source.js';
import { iosTokenUsage } from './source/token-usage.js';
import { failureText, ownOf } from './tool-output.js';
import { iosCompatVersions } from './toolchain.js';
import { iosTokenOutput } from './tokens/output.js';

/** `platforms.ios.options`, when the config loads and the options parse; else null (the defaults). */
async function configuredOptions(root: string): Promise<IosOptions | null> {
  try {
    const parsed = iosOptionsSchema.safeParse((await loadConfig(root)).platforms.ios?.options ?? null);
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // no config, or one that doesn't load: the check reports that itself
  }
}

/**
 * What the adapter throws into the check becomes a unit's detail there, past every stage's own cleaning, and the report
 * holds it: so it is cleaned on its way out. A ToolRefusals passes as it is: each refusal is cleaned where it is made.
 */
async function cleaned<T>(root: string, env: IosDeps['env'], work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ToolRefusals) throw err;
    const own = ownOf([await realpath(root).catch(() => root), root], env);
    throw new Error(failureText(err instanceof Error ? err.message : String(err), own), { cause: err });
  }
}

/** The iOS adapter over `deps`, read at each call (tests pass controlled ones; review codex-1 R22). */
export function createIosAdapter(deps: () => IosDeps = defaultIosDeps) {
    return defineAdapter<IosOptions>({
    platform: 'ios',
    optionsSchema: iosOptionsSchema,
    outputOptionsSchema: iosOutputOptionsSchema,
    hosts: ['darwin'],
    // the copy units read the String Catalogs (`translations`), so an edited catalog runs the source stage at edit (R14)
    sourceReadsTranslations: true,
    sourceLeavesOut: iosLeftOut,
    sourceLinkUnits: iosLinkUnits,
    // at edit only SwiftLint and the checker run, over the Swift files: izzy-ds reads the String Catalogs itself (issue #145)
    filesForTools: (ctx) => swiftForTools(ctx),
    renderedExceptionRules: iosExceptionRules,
    tokenOutput: iosTokenOutput,
    detect: detectIos,
    // only the tools compat.json pins: runCheck makes any other key an error that stops the platform (src/check/run.ts
    // compareCompat), and Xcode stays out of compat.json on purpose (its snapshot pin is PINNED_XCODE); a missing Xcode is
    // the xcode refusal (Task 11 real run)
    // the configured test kit and developer dir (the fix SET_ONE advises; ruling after the Task 11 report)
    // and the tier's developer dir (R03: at edit, the policy the source stage uses)
    toolVersions: async (root, stages, tier) => {
      const o = await configuredOptions(root);
      const d = deps();
      return cleaned(root, d.env, () => iosCompatVersions(root, d, o?.testKit, o?.developerDir === undefined ? {} : { developerDir: o.developerDir }, { tier, stages }));
    },
    run: (ctx, stage) => {
      const d = deps();
      return cleaned(ctx.root, d.env, () => (stage === 'source' ? runIosSource(ctx, d) : runIosRendered(ctx, d)));
    },
    tokenUsage: (ctx, files, onUnread) => {
      const d = deps();
      return cleaned(ctx.root, d.env, () => iosTokenUsage(ctx, files, d, onUnread));
    },
    // spec §7.1: Swift import closures aren't resolved in v1, so every iOS file's closure is unknown
    dependencies: async () => null,
    scan: (root) => scanIos(root, deps()),
    installSteps: (ctx) => iosInstallSteps(ctx, deps()),
  });
}

export const iosAdapter = createIosAdapter();
