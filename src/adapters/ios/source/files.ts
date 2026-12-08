// Which Swift files the iOS source stage reads (Plan 5 Task 5): the `.swift` files the platform's `source` globs match,
// minus its `generated` globs and the token files izzy-ds generated for iOS (registry.generated.ios), and never anything
// under a `.izzy-ds`, `.build`, `DerivedData` or `Pods` folder, at any depth: the kit's own packages, SwiftPM and Xcode
// build output, and CocoaPods' checkouts are not the project's source.
import path from 'node:path';
import type { AdapterContext } from '../../../core/adapter.js';
import { expandRepoGlobs } from '../../../core/glob.js';
import { homeLayout } from '../../../core/layout.js';
import type { IosOptions } from '../options.js';

export const NEVER_SOURCE_DIRS: readonly string[] = Object.freeze(['.izzy-ds', '.build', 'DerivedData', 'Pods']);

/** `all`: the whole source set (the checker's context); `inScope`: the files this run reports on. Both sorted. */
export async function iosSourceFiles(ctx: AdapterContext<IosOptions>): Promise<{ all: string[]; inScope: string[] }> {
  const platform = ctx.config.platforms.ios;
  const source = platform?.source ?? [];
  if (source.length === 0) return { all: [], inScope: [] };
  const registryRoot = homeLayout(ctx.config).registryRoot;
  const emitted = new Set((ctx.registry.generated?.ios ?? []).map((p) => path.posix.normalize(path.posix.join(registryRoot, p))));
  const all = (await expandRepoGlobs(ctx.root, source, platform?.generated ?? [], { skipNames: NEVER_SOURCE_DIRS }))
    .filter((f) => f.endsWith('.swift') && !emitted.has(f) && !f.split('/').some((seg) => NEVER_SOURCE_DIRS.includes(seg)));
  if (ctx.scope.all) return { all, inScope: all };
  const wanted = new Set(ctx.scope.files);
  return { all, inScope: all.filter((f) => wanted.has(f)) };
}
