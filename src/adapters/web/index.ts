// The web adapter (Plan 4 Task 16): the source stage, the rendered stage, token output, token usage, the module graph and
// the install steps (Task 15) and the read-only adoption scan (Task 14). This module only exports: src/adapters/index.ts
// lists the adapter.
import { defineAdapter, type Detection } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { webDependencies } from './graph.js';
import { webInstallSteps } from './install.js';
import { webOptionsSchema, webOutputOptionsSchema, type WebOptions } from './options.js';
import { findWebPackageDirs } from './project.js';
import { AXE_RULE_IDS, AXE_VERSION } from './rendered/axe-rules.js';
import { REFLOW_RULE } from './rendered/reflow.js';
import { TEXT_SPACING_RULE } from './rendered/text-spacing.js';
import { runRendered } from './rendered/run-rendered.js';
import { webScan } from './scan.js';
import { webLeftOut } from './source/files.js';
import { catalogsAmong, filesForWebCompile, filesForWebTools, runSource, sourceLinkUnits } from './source/run-source.js';
import { guardedSource } from './tool-guard.js';
import { webTokenOutput } from './tokens/output.js';
import { webToolVersions } from './tools.js';
import { webTokenUsage } from './usage.js';

/** A web project: `.izzy-ds/config.json` configures `platforms.web`, or a package.json at depth ≤ 2 lists a web framework. */
async function detect(root: string): Promise<Detection> {
  try {
    if ((await loadConfig(root)).platforms.web !== undefined) return { found: true, gaps: [] };
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a web package
  }
  const { dirs, gaps } = await findWebPackageDirs(root);
  // a folder that can be entered and not listed can hold the app it found, by name: that one was not looked for in vain
  return { found: dirs.length > 0, gaps: gaps.filter((g) => !dirs.includes(g.path)) };
}

export const webAdapter = defineAdapter<WebOptions>({
  platform: 'web',
  optionsSchema: webOptionsSchema,
  outputOptionsSchema: webOutputOptionsSchema,
  // A spec's rendered-exceptions may cover axe's audit (issue #160), a third-party judge that can be wrong on an
  // element, at 1280 px or at 320 (web/axe-320/<rule>, issue #270); web/reflow (issue #125), whose criterion itself exempts content that needs two dimensions; and web/text-spacing
  // (issue #126), whose criterion is met where the page shows what is cut off another way. Never a screenshot comparison, a hard-coded string, motion, impeccable (it has its own reasoned marker) or
  // Storybook's a11y run (its overrides carry their own reason). The id must be a rule of the axe-core the kit pins, so a
  // misspelt one is refused rather than left to match nothing (review finding 8 of #160).
  renderedExceptionRules: (rule) => {
    if (rule === REFLOW_RULE || rule === TEXT_SPACING_RULE) return { allowed: true };
    const id = /^web\/axe(?:-320)?\/([^/]+)$/.exec(rule)?.[1];
    if (id === undefined) return { allowed: false, why: "only axe's audit, web/axe/<rule> and web/axe-320/<rule>, web/reflow and web/text-spacing can be excepted on web" };
    return AXE_RULE_IDS.has(id) ? { allowed: true } : { allowed: false, why: `${id} is not a rule of axe-core ${AXE_VERSION}` };
  },
  tokenOutput: webTokenOutput,
  detect,
  toolVersions: (root, stages) => webToolVersions(root, undefined, stages),
  async run(ctx, stage) {
    // the source stage runs the project's tools in this process: under the trust-boundary hook (tool-guard.ts); the rendered
    // stage runs Playwright in a child, and says in a unit what it can't run (rendered/run-rendered.ts)
    return stage === 'source' ? guardedSource(ctx.root, () => runSource(ctx)) : runRendered(ctx);
  },
  sourceLinkUnits,
  sourceAlsoReads: catalogsAmong,
  sourceLeavesOut: webLeftOut,
  filesForTools: filesForWebTools,
  filesForCompile: filesForWebCompile,
  tokenUsage: webTokenUsage,
  dependencies: webDependencies,
  scan: (root, said) => webScan(root, {}, said),
  installSteps: webInstallSteps,
});
