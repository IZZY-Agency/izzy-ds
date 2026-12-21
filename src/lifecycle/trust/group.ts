// The grouped trust lines (the coordinator's ruling on the Android registration): `doctor`, `trust --status` and the
// `trust` prompt print more than GROUP_LIMIT items of one kind under one folder as one line, so a configured JDK (527
// files) or a removed one (528 "no longer there") is a line, not a screen. `trust --all` prints every item as before.
// What a launch starts (TrustedExecutable.starts) is never folded in: it stays on its own line, and only the files beside
// it are grouped. A path no resolver names any more (a javaHome removed from the config) can't be told apart, so it is
// grouped like the rest.

import path from 'node:path';

export const GROUP_LIMIT = 10;

/** `folder` is written as its items write it, with its trailing separator (`/opt/jdk/`, `C:\jdk\`). */
export type Placed<T> = { item: T } | { folder: string; items: T[] };

interface Node {
  dirs: string[];
  sep: string;
  top: boolean;
  direct: number[];
  children: Map<string, Node>;
  count: number;
}

// review 2 S8: a Windows absolute path (`C:\…`, `\\host\share\…`) is split at both separators, as Windows reads it;
// anything else (a POSIX path, a repository-relative key) at `/` only. Told by its shape, so the same on every host: no
// POSIX host has a native absolute path of that shape.
function split(p: string): { sep: string; dirs: string[] } {
  if (!p.startsWith('/') && path.win32.isAbsolute(p)) return { sep: '\\', dirs: p.split(/[\\/]/).slice(0, -1) };
  return { sep: '/', dirs: p.split('/').slice(0, -1) };
}

// the top, never a group: no folder; `/`; a drive (`C:`); a share (`\\host\share`)
const topDirs = (dirs: readonly string[], sep: string): boolean =>
  dirs.join('/') === '' || (sep === '\\' && (/^[A-Za-z]:$/.test(dirs[0] ?? '') ? dirs.length === 1 : dirs[0] === '' && dirs[1] === '' && dirs.length <= 4));

/**
 * Items in input order, with each run of more than GROUP_LIMIT under one folder folded into one entry at its first
 * item. The folder is the deepest one that holds the run; a folder whose items lie almost all (all but GROUP_LIMIT or
 * fewer) in one subfolder is split, so a few files beside a large folder keep their own lines. Never the top (`/`, or
 * a repository-relative name with no folder). A kept item is never folded in.
 */
export function groupByFolder<T>(items: readonly T[], pathOf: (t: T) => string, keep: (t: T) => boolean = () => false): Placed<T>[] {
  const root: Node = { dirs: [], sep: '/', top: true, direct: [], children: new Map(), count: 0 };
  items.forEach((t, i) => {
    if (keep(t)) return;
    const { sep, dirs } = split(pathOf(t));
    let node = root;
    node.count++;
    for (const d of dirs) {
      let next = node.children.get(d);
      if (next === undefined) {
        const at = [...node.dirs, d];
        next = { dirs: at, sep, top: topDirs(at, sep), direct: [], children: new Map(), count: 0 };
        node.children.set(d, next);
      }
      next.count++;
      node = next;
    }
    node.direct.push(i);
  });

  const groupOf = new Map<number, { folder: string; members: number[] }>();
  const members = (n: Node): number[] => [...n.direct, ...[...n.children.values()].flatMap(members)].sort((a, b) => a - b);
  const place = (start: Node): void => {
    let node = start;
    while (node.direct.length === 0 && node.children.size === 1) node = node.children.values().next().value!;
    if (node.count <= GROUP_LIMIT) return;
    const kids = [...node.children.values()];
    if (node.top) {
      kids.forEach(place);
      return;
    }
    const big = kids.filter((k) => k.count > GROUP_LIMIT);
    if (big.length === 1 && node.count - big[0]!.count <= GROUP_LIMIT) {
      place(big[0]!);
      return;
    }
    const group = { folder: node.dirs.join(node.sep) + node.sep, members: members(node) };
    for (const i of group.members) groupOf.set(i, group);
  };
  place(root);

  const out: Placed<T>[] = [];
  items.forEach((t, i) => {
    const g = groupOf.get(i);
    if (g === undefined) out.push({ item: t });
    else if (g.members[0] === i) out.push({ folder: g.folder, items: g.members.map((m) => items[m]!) });
  });
  return out;
}

// The kinds trustDifferences (store.ts diffMap) writes, each with its plural, and the labels it puts before an item.
const KINDS: Record<string, string> = {
  'is new': 'are new',
  'is no longer there': 'are no longer there',
  appeared: 'appeared',
  'is gone': 'are gone',
  changed: 'changed',
};
const REASON = /^(the real path of |the dependency lookup |the dependency )?(.+) (is new|is no longer there|appeared|is gone|changed) since it was trusted$/s;

// the path an item is grouped by: a file's own path; a dependency's real folder (`<name> at <folder>`); a lookup's
// importer folder (`<name> from <folder>`). A package name holds no space (store.ts checks it), so the folder starts
// after the first ` at ` or ` from `, and a folder named `work at home` stays whole (review 2 S9)
function itemPath(label: string, item: string): string {
  if (label === 'the dependency ') return item.slice(item.indexOf(' at ') + 4);
  if (label === 'the dependency lookup ') return item.slice(item.indexOf(' from ') + 6);
  return item;
}

function groupLine(label: string, kind: string, n: number, folder: string): string {
  const where = `under ${folder} ${KINDS[kind]} since it was trusted`;
  if (label === 'the real path of ') return `the real paths of ${n} files ${where}`;
  if (label === 'the dependency ') return `${n} dependencies ${where}`;
  if (label === 'the dependency lookup ') return `${n} dependency lookups ${where}`;
  return `${n} files ${where}`;
}

/**
 * trustDifferences' lines with more than GROUP_LIMIT of one kind under one folder as one line (groupByFolder), in
 * order; `grouped` says whether any line was folded, so the caller names `trust --status --all`. `starts` holds the
 * paths a launch starts: their lines stay as they are. A line of another shape is kept as it is.
 */
export function groupTrustReasons(reasons: readonly string[], starts: ReadonlySet<string> = new Set()): { lines: string[]; grouped: boolean } {
  type Parsed = { index: number; label: string; kind: string; item: string };
  const buckets = new Map<string, Parsed[]>();
  reasons.forEach((r, index) => {
    const m = REASON.exec(r);
    if (m === null) return;
    const label = m[1] ?? '';
    const key = `${label}\u0000${m[3]!}`;
    const list = buckets.get(key) ?? [];
    list.push({ index, label, kind: m[3]!, item: m[2]! });
    buckets.set(key, list);
  });
  const replaced = new Map<number, string | null>(); // index → its group's line (first member) or null (folded)
  for (const list of buckets.values()) {
    const placed = groupByFolder(list, (p) => itemPath(p.label, p.item), (p) => (p.label === '' || p.label === 'the real path of ') && starts.has(p.item));
    for (const p of placed) {
      if (!('folder' in p)) continue;
      const first = p.items[0]!;
      replaced.set(first.index, groupLine(first.label, first.kind, p.items.length, p.folder));
      for (const other of p.items.slice(1)) replaced.set(other.index, null);
    }
  }
  const lines: string[] = [];
  reasons.forEach((r, i) => {
    const g = replaced.get(i);
    if (g === undefined) lines.push(r);
    else if (g !== null) lines.push(g);
  });
  return { lines, grouped: replaced.size > 0 };
}
