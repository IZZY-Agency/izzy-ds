// Token usage on iOS (Plan 5 Task 5): the checker's `usage` (file → the registry symbols it references) mapped to token
// names through indexRegistry. A symbol the registry does not know is dropped.
import { gapsInScope } from '../../../check/gaps.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { repoPaths } from '../../../core/glob.js';
import { indexRegistry } from '../../../core/registry.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { IosToolError } from '../toolchain.js';
import { runChecker } from './checker.js';
import { iosSourceFiles } from './files.js';

export function usageToTokens(ctx: Pick<AdapterContext<IosOptions>, 'registry'>, usage: Record<string, string[]>): Record<string, string[]> {
  const index = indexRegistry(ctx.registry);
  const out: Record<string, string[]> = {};
  for (const [file, symbols] of Object.entries(usage)) {
    const names = new Set<string>();
    for (const s of symbols) {
      const t = index.get(s);
      if (t !== undefined && t.names.ios === s) names.add(t.name);
    }
    out[file] = [...names].sort();
  }
  return out;
}

/**
 * file → token names, for `files` that are in the iOS source set, under the name asked for: a spec may hold another Unicode form
 * of it than the disk lists, which is what the checker is given. Any other gets no entry: it is no iOS source, or it is
 * one in a folder that could not be listed, which `onUnread` is told, as what it uses is not known.
 */
export async function iosTokenUsage(ctx: AdapterContext<IosOptions>, files: string[], deps: IosDeps, onUnread?: (file: string) => void): Promise<Record<string, string[]>> {
  if (deps.os !== 'darwin') throw new IosToolError('checker', 'the Swift checker runs only on macOS');
  const { all, gaps, takes } = await iosSourceFiles({ ...ctx, scope: { all: true } });
  // a usage list judges nothing: the source stage names each folder, and the caller learns which of its files lie in one
  for (const f of new Set(files)) {
    if (gapsInScope(ctx.root, gaps, { all: false, files: [f], components: [] }, takes).length > 0) onUnread?.(f);
  }
  const paths = repoPaths(ctx.root, ctx.run);
  const askedAs = new Map<string, string[]>();
  for (const f of new Set(files)) for (const listed of paths.named(all, [f])) askedAs.set(listed, [...(askedAs.get(listed) ?? []), f]);
  const inScope = [...askedAs.keys()].sort();
  if (inScope.length === 0) return {};
  const usage = usageToTokens(ctx, (await runChecker(ctx, { inScope, all }, deps)).usage);
  return Object.fromEntries(Object.entries(usage).flatMap(([listed, names]) => (askedAs.get(listed) ?? [listed]).map((f) => [f, names])));
}
