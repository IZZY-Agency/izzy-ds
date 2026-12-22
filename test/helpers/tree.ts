// What a run left in a folder: a digest of every entry before it and after it, and what differs.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';

/** Every entry under `dir`, ignored files and .git included: a file by its hash, a folder and a link as such. */
export function digestTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (e.isSymbolicLink()) out.set(rel, `link:${readlinkSync(p)}`);
      else if (e.isDirectory()) {
        out.set(`${rel}/`, 'dir');
        walk(p);
      } else out.set(rel, createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

/** What differs between two digests, as `+ path`, `- path` and `~ path` lines. */
export const changes = (before: Map<string, string>, after: Map<string, string>): string[] => [
  ...[...after.keys()].filter((k) => !before.has(k)).map((k) => `+ ${k}`),
  ...[...before.keys()].filter((k) => !after.has(k)).map((k) => `- ${k}`),
  ...[...before].filter(([k, v]) => after.has(k) && after.get(k) !== v).map(([k]) => `~ ${k}`),
].sort();
