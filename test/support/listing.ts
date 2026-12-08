// Test-only: a tree's content as lines, to compare before and after a run.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * Every entry under `r`, recursively: directories as `<path>/`, files as `<path> <sha256>`, symlinks as `<path> -> <target>`.
 * An entry that vanishes between the directory read and its stat is skipped: git's own auto-maintenance creates and removes
 * `.git/objects/maintenance.lock` (and other files) while a test walks the repository it made.
 */
export function listing(r: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(r, rel)).sort();
    } catch (e) {
      if (gone(e)) return;
      throw e;
    }
    for (const name of names) {
      const child = rel === '' ? name : `${rel}/${name}`;
      try {
        const st = fs.lstatSync(path.join(r, child));
        if (st.isSymbolicLink()) out.push(`${child} -> ${fs.readlinkSync(path.join(r, child))}`);
        else if (st.isDirectory()) {
          out.push(`${child}/`);
          walk(child);
        } else if (st.isFile()) out.push(`${child} ${createHash('sha256').update(fs.readFileSync(path.join(r, child))).digest('hex')}`);
        else out.push(`${child} (not a file: never read)`); // a FIFO would block the read
      } catch (e) {
        if (!gone(e)) throw e;
      }
    }
  };
  walk('');
  return out;
}
