// The `tokens-source` core check: reports why the token source can't be loaded. It is the check that reports the
// source error, so it doesn't use homeCheck (which maps that error to `not-run`).
import { homeLayout } from '../core/layout.js';
import type { CoreCheck } from '../core/seams.js';
import { loadTokenSource } from './resolve.js';

const UNIT = 'core:tokens:source';

export const tokenSourceCheck: CoreCheck = {
  name: 'tokens-source',
  stage: 'spec',
  async run(ctx) {
    if (ctx.config.role === 'consumer') return [];
    try {
      await loadTokenSource(ctx.root, homeLayout(ctx.config).tokens);
      return [{ unit: UNIT, scope: 'core', stage: 'spec', outcome: 'pass', findings: [] }];
    } catch (err) {
      return [{ unit: UNIT, scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: err instanceof Error ? err.message : String(err) }];
    }
  },
};
