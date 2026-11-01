// The web adapter (Plan 4 Task 16), W1 slice: the source stage, token output, token usage and the module graph. The
// rendered stage (Tasks 11–13), the adoption scan (Task 14) and the install steps (Task 15) come in W2; until then
// each says so: the rendered stage as one not-run unit, the scan and the install steps as a NotBuiltError, never as empty
// data that would look real. This module only exports: src/adapters/index.ts lists the adapter.
import { defineAdapter } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { SET_UP_BY_HAND } from '../../core/setup-guide.js';
import type { CheckUnitResult } from '../../core/types.js';
import { webDependencies } from './graph.js';
import { webOptionsSchema, webOutputOptionsSchema, type WebOptions } from './options.js';
import { findWebPackageDirs } from './project.js';
import { runSource } from './source/run-source.js';
import { guardedSource } from './tool-guard.js';
import { webTokenOutput } from './tokens/output.js';
import { webToolVersions } from './tools.js';
import { webTokenUsage } from './usage.js';

/** The rendered stage's one unit while it isn't built (W1). */
export const RENDERED_NOT_BUILT: CheckUnitResult = {
  unit: 'web:rendered',
  scope: 'web',
  stage: 'rendered',
  outcome: 'not-run',
  findings: [],
  detail: "the web rendered stage isn't built yet (Plan 4 Tasks 11–13); run izzy-ds check --stage spec freshness source",
};

/** The NotBuiltError messages of the adoption scan and the install steps; `izzy-ds scan` and `izzy-ds init` print them. */
export const SCAN_NOT_BUILT = `the web adoption scan isn't built yet (Plan 4 Task 14); ${SET_UP_BY_HAND}`;
export const INSTALL_STEPS_NOT_BUILT = `the web install steps aren't built yet (Plan 4 Task 15); ${SET_UP_BY_HAND}`;

/** A part of the web adapter that isn't built yet (W1): its message names the task that builds it. */
export class NotBuiltError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotBuiltError';
  }
}

/** A web project: `.izzy-ds/config.json` configures `platforms.web`, or a package.json at depth ≤ 2 lists a web framework. */
async function detect(root: string): Promise<boolean> {
  try {
    if ((await loadConfig(root)).platforms.web !== undefined) return true;
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a web package
  }
  return (await findWebPackageDirs(root)).length > 0;
}

export const webAdapter = defineAdapter<WebOptions>({
  platform: 'web',
  optionsSchema: webOptionsSchema,
  outputOptionsSchema: webOutputOptionsSchema,
  tokenOutput: webTokenOutput,
  detect,
  toolVersions: (root, stages) => webToolVersions(root, undefined, stages),
  async run(ctx, stage) {
    // the source stage runs the project's tools in this process: under the trust-boundary hook (tool-guard.ts)
    return stage === 'source' ? guardedSource(ctx.root, () => runSource(ctx)) : [{ ...RENDERED_NOT_BUILT, findings: [] }];
  },
  tokenUsage: webTokenUsage,
  dependencies: webDependencies,
  async scan() {
    throw new NotBuiltError(SCAN_NOT_BUILT);
  },
  async installSteps() {
    throw new NotBuiltError(INSTALL_STEPS_NOT_BUILT);
  },
});
