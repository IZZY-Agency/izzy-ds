// The per-platform token allowlist (spec §6.4): a component and the files only it imports may use exactly the tokens
// its spec lists for that platform. Tokens inside a built-from child count for the child.
import type { DependencyGraph } from '../check/graph.js';
import { indexRegistry, type Registry } from '../core/registry.js';
import type { Platform } from '../core/types.js';

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The files whose tokens count for `component` on `platform`: its implementation set (the implementation file and its
 * import closure) minus the whole implementation set of every other spec whose implementation file is in that set. Its
 * own implementation file is never subtracted. Each subtraction reads the original sets in one pass, so a cycle
 * terminates and each spec of a mutual import still owns its own file. An unresolved platform has no closure to
 * subtract from: just the implementation file.
 */
export function ownedFiles(g: DependencyGraph, platform: Platform, component: string): string[] {
  const mine = Object.hasOwn(g.components, component) ? g.components[component]?.inputs[platform] : undefined;
  const self = mine?.implementationFile;
  if (!mine || self === undefined) return [];
  if (g.unresolved.includes(platform)) return [self];
  const owned = new Set(mine.implementation);
  const mineSet = new Set(mine.implementation);
  for (const other of Object.values(g.components)) {
    if (other.name === component) continue;
    const theirs = other.inputs[platform];
    if (!theirs || theirs.implementationFile === undefined || !mineSet.has(theirs.implementationFile)) continue;
    for (const f of theirs.implementation) if (f !== self) owned.delete(f);
  }
  return [...owned].sort(compare);
}

export interface AllowlistResult {
  notAllowed: { token: string; file: string }[];
  stale: string[];
}

/**
 * Compares what `owned` files use with `allowlist`. A returned name counts as its registry token whether it is the
 * dotted name, a platform name or an alias; a name outside the registry stays as it is. `notAllowed` has each unlisted
 * token once, with the first sorted owned file that uses it; `stale` lists the allowed tokens no owned file uses.
 * Both are sorted.
 */
export function checkAllowlist(allowlist: string[], owned: string[], usage: Record<string, string[]>, registry: Registry): AllowlistResult {
  const index = indexRegistry(registry);
  // a dotted name isn't an index key and stands for itself, like any name outside the registry
  const canonical = (name: string): string => index.get(name)?.name ?? name;
  const allowed = new Set(allowlist.map(canonical));
  const firstFile = new Map<string, string>();
  for (const file of [...new Set(owned)].sort(compare)) {
    const names = Object.hasOwn(usage, file) ? (usage[file] ?? []) : [];
    for (const name of names) {
      const token = canonical(name);
      if (!firstFile.has(token)) firstFile.set(token, file);
    }
  }
  return {
    notAllowed: [...firstFile.keys()].filter((t) => !allowed.has(t)).sort(compare).map((token) => ({ token, file: firstFile.get(token)! })),
    stale: [...allowed].filter((t) => !firstFile.has(t)).sort(compare),
  };
}
