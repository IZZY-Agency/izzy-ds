// Which Swift files the iOS source stage reads (Plan 5 Task 5): the `.swift` files the platform's `source` globs match,
// minus its `generated` globs and the token files izzy-ds generated for iOS (registry.generated.ios), and never anything
// under a `.izzy-ds`, `.build`, `DerivedData` or `Pods` folder, at any depth: the kit's own packages, SwiftPM and Xcode
// build output, and CocoaPods' checkouts are not the project's source.
import path from 'node:path';
import { gapsInScope } from '../../../check/gaps.js';
import { byGenerated, type WalkRules } from '../../../check/left-out.js';
import { sourceLinks, type SourceLink } from '../../../check/links.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { keepEndings, repoPaths, walkRepo, type RepoGap } from '../../../core/glob.js';
import { homeLayout } from '../../../core/layout.js';
import type { IosOptions } from '../options.js';

export const NEVER_SOURCE_DIRS: readonly string[] = Object.freeze(['.izzy-ds', '.build', 'DerivedData', 'Pods']);

export interface IosSourceFiles {
  all: string[]; // the whole source set (the checker's context)
  inScope: string[]; // the files this run reports on
  // every link the walk did not follow, a linked folder too, whatever the scope: never given to a tool. Which of them a run
  // reports on is told together with the catalogs' (run-source.ts linksOfRun)
  links: SourceLink[];
  // what the walk could not look at and this run answers for (issue #121): the stage gives each its unit
  gaps: RepoGap[];
  takes: (file: string) => boolean; // whether the walk takes a file of this path
}

// the token files izzy-ds generated for iOS, as repository paths
function emittedOf(ctx: AdapterContext<IosOptions>): ReadonlySet<string> {
  const registryRoot = homeLayout(ctx.config).registryRoot;
  return new Set((ctx.registry.generated?.ios ?? []).map((p) => path.posix.normalize(path.posix.join(registryRoot, p))));
}
const inNeverSourceDir = (f: string) => f.split('/').slice(0, -1).some((seg) => NEVER_SOURCE_DIRS.includes(seg));
const isSwift = keepEndings(['.swift']);
const isSourceOf = (emitted: ReadonlySet<string>) =>
  keepEndings(['.swift'], { and: (f) => !emitted.has(f) && !inNeverSourceDir(f) && !f.split('/').includes('node_modules') });

/** How the walk of `platforms.ios.source` judges a path. */
export function swiftRules(ctx: AdapterContext<IosOptions>): WalkRules {
  const globs = ctx.config.platforms.ios?.source ?? [];
  const generated = ctx.config.platforms.ios?.generated ?? [];
  const emitted = emittedOf(ctx);
  const leftByGenerated = byGenerated(ctx, 'ios', globs, generated);
  return {
    globs,
    takes: (f) => repoPaths(ctx.root, ctx.run).takes(f, globs, generated, isSourceOf(emitted)),
    why: (f) =>
      inNeverSourceDir(f) ? `it lies in a folder the Swift checks skip by its name (${NEVER_SOURCE_DIRS.join(', ')})`
      // the walk goes by the registry at every tier, so it is all that is known here: a stale one may name the project's own file
      : emitted.has(f) ? "the kit's registry lists it as a file izzy-ds writes; if it is not, the registry is stale, which a check at the pr tier tells"
      : leftByGenerated(f) ?? (isSwift(f) ? undefined : 'it is no Swift file (.swift)'),
  };
}

/**
 * The lists sorted. A name in `scope.files` and the one the file system lists may differ in Unicode form (É precomposed or E +
 * combining accent; review codex-1, V06): repoPaths tells whether they are one file. What is passed to the tools and
 * reported is always the on-disk spelling.
 */
export async function iosSourceFiles(ctx: AdapterContext<IosOptions>): Promise<IosSourceFiles> {
  const platform = ctx.config.platforms.ios;
  const source = platform?.source ?? [];
  if (source.length === 0) return { all: [], inScope: [], links: [], gaps: [], takes: () => false };
  const emitted = emittedOf(ctx);
  const generated = platform?.generated ?? [];
  // `node_modules` too: the walk never enters one, and a scoped name is judged by this filter alone
  const isSource = isSourceOf(emitted);
  const { files: all, links: linkedFiles, linkedFolders, gaps } = await walkRepo(ctx.root, source, generated, { skipNames: NEVER_SOURCE_DIRS, keep: isSource, linkedFolders: true, run: ctx.run });
  const links = sourceLinks(linkedFiles, linkedFolders);
  const paths = repoPaths(ctx.root, ctx.run);
  const { takes } = swiftRules(ctx);
  if (ctx.scope.all) return { all, inScope: all, links, gaps, takes };
  const inScope = paths.named(all, ctx.scope.files); // V06: one file, either Unicode form
  const met = gapsInScope(ctx.root, gaps, ctx.scope, takes, ctx.rejected);
  return { all, inScope, links, gaps: met, takes };
}

/**
 * The files the stage gives to SwiftLint and the checker over this scope (Adapter.filesForTools): its own selection, asked
 * before it runs, in the scope's spelling. A linked source is not one: the stage reports it without a tool.
 */
export async function swiftForTools(ctx: AdapterContext<IosOptions>): Promise<string[]> {
  const { inScope } = await iosSourceFiles(ctx);
  if (ctx.scope.all) return inScope;
  return repoPaths(ctx.root, ctx.run).named(ctx.scope.files, inScope);
}
