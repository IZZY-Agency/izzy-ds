// The web adapter (Plan 4 Task 16): the source stage, the rendered stage, token output, token usage, the module graph and
// the install steps (Task 15). The adoption scan (Task 14) isn't built yet: it throws a NotBuiltError, never returning empty
// data that would look real. This module only exports: src/adapters/index.ts lists the adapter.
import { defineAdapter } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { SET_UP_BY_HAND } from '../../core/setup-guide.js';
import { webDependencies } from './graph.js';
import { webInstallSteps } from './install.js';
import { webOptionsSchema, webOutputOptionsSchema, type WebOptions } from './options.js';
import { findWebPackageDirs } from './project.js';
import { runRendered } from './rendered/run-rendered.js';
import { runSource } from './source/run-source.js';
import { guardedSource } from './tool-guard.js';
import { webTokenOutput } from './tokens/output.js';
import { webToolVersions } from './tools.js';
import { webTokenUsage } from './usage.js';

/** The NotBuiltError message of the adoption scan; `izzy-ds scan` prints it. */
export const SCAN_NOT_BUILT = `the web adoption scan isn't built yet (Plan 4 Task 14); ${SET_UP_BY_HAND}`;

/** A part of the web adapter that isn't built yet: its message names the task that builds it. */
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
    // the source stage runs the project's tools in this process: under the trust-boundary hook (tool-guard.ts); the rendered
    // stage runs Playwright in a child, and says in a unit what it can't run (rendered/run-rendered.ts)
    return stage === 'source' ? guardedSource(ctx.root, () => runSource(ctx)) : runRendered(ctx);
  },
  tokenUsage: webTokenUsage,
  dependencies: webDependencies,
  async scan() {
    throw new NotBuiltError(SCAN_NOT_BUILT);
  },
  installSteps: webInstallSteps,
});
