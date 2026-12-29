// Which changed files a source stage leaves out, and why (Adapter.sourceLeavesOut, issue #328), asked of the rules of the
// stage's own walks. A reason is a fact found for that file: one a walk neither takes nor explains is not named, so that the
// check still reports it as a file with no result.
import type { AdapterContext, LeftOutFile } from '../core/adapter.js';
import { repoPaths } from '../core/glob.js';

/** One walk of a source stage, as far as it judges a path. */
export interface WalkRules {
  globs: readonly string[];
  takes: (file: string) => boolean; // whether the walk would answer a file of this path (RepoPaths.takes)
  why: (file: string) => string | undefined; // of a file its globs match and it doesn't take
}

// The folder of the path that no walk enters, whatever its globs (src/core/glob.ts): a walk's `takes` judges by globs and
// excludes alone
function neverEntered(file: string): string | undefined {
  const folders = file.split('/').slice(0, -1);
  return folders[0] === '.git' ? '.git' : folders.find((f) => f === 'node_modules');
}

/** Why `generated` leaves the file out, or undefined when it doesn't. */
export const byGenerated = ({ root, run }: Pick<AdapterContext<unknown>, 'root' | 'run'>, platform: string, globs: readonly string[], generated: readonly string[]) =>
  (file: string): string | undefined => (repoPaths(root, run).takes(file, globs, generated) ? undefined : `platforms.${platform}.generated leaves it out`);

/** Those of the scope's files that no walk whose globs match them takes, where each of those walks says why. */
export function leftOutFiles({ root, run, scope }: Pick<AdapterContext<unknown>, 'root' | 'run' | 'scope'>, walks: readonly WalkRules[]): LeftOutFile[] {
  if (scope.all) return [];
  return scope.files.flatMap((file) => {
    const reached = walks.filter((w) => repoPaths(root, run).matches(file, w.globs));
    if (reached.length === 0) return [];
    const never = neverEntered(file);
    if (never !== undefined) return [{ file, why: `it lies in a ${never} folder, which the check never enters` }];
    const whys = reached.map((w) => (w.takes(file) ? undefined : w.why(file)));
    return whys.includes(undefined) ? [] : [{ file, why: [...new Set(whys)].join(', and ') }];
  });
}
