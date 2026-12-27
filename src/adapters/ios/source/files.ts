// Which Swift files the iOS source stage reads (Plan 5 Task 5): the `.swift` files the platform's `source` globs match,
// minus its `generated` globs and the token files izzy-ds generated for iOS (registry.generated.ios), and never anything
// under a `.izzy-ds`, `.build`, `DerivedData` or `Pods` folder, at any depth: the kit's own packages, SwiftPM and Xcode
// build output, and CocoaPods' checkouts are not the project's source.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { gapsInScope } from '../../../check/gaps.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { takesFile, walkRepo, type RepoGap } from '../../../core/glob.js';
import { homeLayout } from '../../../core/layout.js';
import { isRepoPath } from '../../../core/safe-fs.js';
import type { IosOptions } from '../options.js';

export const NEVER_SOURCE_DIRS: readonly string[] = Object.freeze(['.izzy-ds', '.build', 'DerivedData', 'Pods']);

/**
 * The key two spellings of one path share (review codex-1, V06): a name in `scope.files` and the name the file system
 * lists may differ in Unicode form (É precomposed or E + combining accent), so they are compared in NFC. What is passed
 * to the tools and reported is always the on-disk spelling.
 */
export const pathKey = (p: string): string => p.normalize('NFC');

/** True when a folder on the way to `rel`, or `rel` itself, is a symbolic link. */
async function throughLink(root: string, rel: string): Promise<boolean> {
  const segs = rel.split('/');
  for (let i = 1; i <= segs.length; i++) {
    try {
      if ((await lstat(path.join(root, ...segs.slice(0, i)))).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export interface IosSourceFiles {
  all: string[]; // the whole source set (the checker's context)
  inScope: string[]; // the files this run reports on
  // Swift sources this run would report on that are symbolic links, or lie under a linked folder (review codex-1, V07):
  // never followed, never given to a tool, each an `error` unit
  links: string[];
  // what the walk could not look at and this run answers for (issue #121): the stage gives each its unit
  gaps: RepoGap[];
  takes: (file: string) => boolean; // whether the walk takes a file of this path
}

/** The lists sorted. */
export async function iosSourceFiles(ctx: AdapterContext<IosOptions>): Promise<IosSourceFiles> {
  const platform = ctx.config.platforms.ios;
  const source = platform?.source ?? [];
  if (source.length === 0) return { all: [], inScope: [], links: [], gaps: [], takes: () => false };
  const registryRoot = homeLayout(ctx.config).registryRoot;
  const emitted = new Set((ctx.registry.generated?.ios ?? []).map((p) => path.posix.normalize(path.posix.join(registryRoot, p))));
  const generated = platform?.generated ?? [];
  // `node_modules` too: the walk never enters one, and a scoped name is judged by this filter alone
  const isSource = (f: string) => f.endsWith('.swift') && !emitted.has(f) && !f.split('/').some((seg) => NEVER_SOURCE_DIRS.includes(seg) || seg === 'node_modules');
  const { files: all, links: globLinks, gaps } = await walkRepo(ctx.root, source, generated, { skipNames: NEVER_SOURCE_DIRS, keep: isSource });
  const takes = (f: string) => takesFile(f, source, generated, isSource);
  if (ctx.scope.all) return { all, inScope: all, links: globLinks, gaps, takes };
  const wanted = new Set(ctx.scope.files.map(pathKey));
  const inScope = all.filter((f) => wanted.has(pathKey(f)));
  const links = new Set(globLinks.filter((f) => wanted.has(pathKey(f))));
  // a scoped name the walk can't reach because a folder on its way is a link: a source by the globs, reached through one
  const known = new Set([...all, ...globLinks].map(pathKey));
  for (const name of ctx.scope.files) {
    const matches = source.some((g) => path.posix.matchesGlob(name, g)) && !generated.some((g) => path.posix.matchesGlob(name, g));
    if (isRepoPath(name) && isSource(name) && matches && !known.has(pathKey(name)) && (await throughLink(ctx.root, name))) links.add(name);
  }
  const met = gapsInScope(ctx.root, gaps, ctx.scope, takes, ctx.rejected);
  return { all, inScope, links: [...links].sort(), gaps: met, takes };
}

/**
 * The files the stage gives to SwiftLint and the checker over this scope (Adapter.filesForTools): its own selection, asked
 * before it runs, in the scope's spelling (pathKey). A linked source is not one: the stage reports it without a tool.
 */
export async function swiftForTools(ctx: AdapterContext<IosOptions>): Promise<string[]> {
  const { inScope } = await iosSourceFiles(ctx);
  if (ctx.scope.all) return inScope;
  const taken = new Set(inScope.map(pathKey));
  return ctx.scope.files.filter((f) => taken.has(pathKey(f)));
}
