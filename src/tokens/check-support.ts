// The consumer guard and error mapping shared by the home-only token core checks (Tasks 11-13).
import { homeLayout } from '../core/layout.js';
import type { CoreCheck, CoreCheckContext } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { TokenSourceError } from './errors.js';
import { loadTokenSource, type TokenSource } from './resolve.js';

export const SOURCE_INVALID = 'token source invalid (see core:tokens:source)';

/**
 * A core check that runs only where the home lives. In a consumer it returns [] without reading anything. Otherwise
 * it loads the token source from `homeLayout(config).tokens` and hands it to `run`. A TokenSourceError, which
 * core:tokens:source reports, gives one `not-run` unit `unit`; any other throw, a KitFileError included, gives one
 * `error` unit `unit` whose detail is the error's message.
 */
export function homeCheck(
  name: string,
  stage: 'freshness' | 'spec',
  unit: string, // the id of the single unit reported when `run` can't run, e.g. 'core:contrast'
  run: (ctx: CoreCheckContext, source: TokenSource) => Promise<CheckUnitResult[]>,
): CoreCheck {
  return {
    name,
    stage,
    // `run` in this body is the parameter: a method definition binds no name of its own.
    async run(ctx) {
      if (ctx.config.role === 'consumer') return [];
      try {
        return await run(ctx, await loadTokenSource(ctx.root, homeLayout(ctx.config).tokens));
      } catch (err) {
        if (err instanceof TokenSourceError) return [{ unit, scope: 'core', stage, outcome: 'not-run', findings: [], detail: SOURCE_INVALID }];
        return [{ unit, scope: 'core', stage, outcome: 'error', findings: [], detail: err instanceof Error ? err.message : String(err) }];
      }
    },
  };
}
