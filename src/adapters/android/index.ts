// The Android (Jetpack Compose) adapter (Plan 6 Task 11): options (Task 1), token output (Tasks 2-4), detection, the source
// stage (Task 8), the rendered stage (Task 9), the read-only adoption scan (Task 10) and the install steps (Task 11). Each
// method hands its task's function the real dependencies. This module only exports: src/adapters/index.ts lists the
// adapter, and src/core/trust-executables.ts lists its trust resolver (trust.ts).
import { defineAdapter } from '../../core/adapter.js';
import { indexRegistry } from '../../core/registry.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { androidSetupNotes } from './app-needs.js';
import { detectAndroid } from './detect.js';
import { androidExceptionRules } from './exception-rules.js';
import { runProcess } from './exec.js';
import { androidInstallSteps } from './install.js';
import { androidOptionsSchema, androidOutputOptionsSchema, type AndroidOptions } from './options.js';
import { runAndroidRendered } from './rendered.js';
import { scanAndroid } from './scan.js';
import { androidLeftOut, androidLinkUnits, kotlinForDetekt, runAndroidSource, trustedByStore } from './source.js';
import { androidAliases } from './suppressions.js';
import { rulesJarPath } from './tools.js';
import { androidTokenOutput, loadMaterialRoles } from './tokens/output.js';
import { tokenUsageInSource } from './usage.js';
import { androidToolVersions } from './versions.js';

const KOTLIN = /\.kts?$/;

async function textOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export const androidAdapter = defineAdapter<AndroidOptions>({
  platform: 'android',
  optionsSchema: androidOptionsSchema,
  outputOptionsSchema: androidOutputOptionsSchema,
  tokenOutput: androidTokenOutput,
  detect: detectAndroid,
  // the copy units read the string resources (platforms.android.translations, copy.ts), so an edited strings.xml runs
  // the source stage at edit (R14)
  sourceReadsTranslations: true,
  sourceLeavesOut: androidLeftOut,
  sourceLinkUnits: androidLinkUnits,
  // at edit only detekt runs, over the Kotlin files (build scripts too): izzy-ds reads an XML file's suppression markers
  // and strings itself, Lint starts no Gradle there, and the stage takes no other kind of file (issue #145)
  filesForTools: (ctx) => kotlinForDetekt(ctx),
  // a configured javaHome is probed only when the trust store holds it (the source stage's own check); the stages the
  // check runs say which tools it needs (review F9), and with its tier whether the kit's versions count (issue #286)
  toolVersions: (root, stages, tier) => androidToolVersions(root, { env: process.env, run: runProcess, trusted: trustedByStore(root, process.env) }, stages, tier),
  renderedExceptionRules: androidExceptionRules,
  run: (ctx, stage) =>
    stage === 'source'
      ? runAndroidSource(ctx, { run: runProcess, env: process.env, rulesJar: (e) => rulesJarPath(e), trusted: trustedByStore(ctx.root, process.env) })
      : runAndroidRendered(ctx, { run: runProcess, env: process.env }),
  // file -> the registry tokens its Kotlin names (the Material roles count as the tokens they map to); a file that isn't
  // Kotlin (a resource, a font, a golden) or no longer exists names none
  async tokenUsage(ctx, files) {
    const roles = await loadMaterialRoles(ctx.root, ctx.config);
    const aliases = roles === null ? {} : androidAliases(roles);
    const index = indexRegistry(ctx.registry);
    const out: Record<string, string[]> = {};
    for (const file of files) {
      const text = KOTLIN.test(file) ? await textOrNull(ctx.root, file) : null;
      out[file] = text === null ? [] : tokenUsageInSource(text, index, aliases);
    }
    return out;
  },
  // spec §7.1: Kotlin import closures aren't resolved in v1, so every Android file's closure is unknown
  // and its rendered results are never cached. Before this returns closures: a cached finding would name pictures a later
  // run has cleared (rendered.ts, PUBLISHED_DIR)
  dependencies: async () => null,
  scan: (root) => scanAndroid(root),
  setupNotes: (root, config) => androidSetupNotes(root, config),
  installSteps: (ctx) => androidInstallSteps(ctx),
});
