// Shared by the iOS scan tests.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../../src/core/safe-fs.js';

/** Every path under `dir` (links not followed) with its bytes' digest: the read-only check, with no exclusions. */
export function digestTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel))) {
      const r = rel === '' ? name : `${rel}/${name}`;
      const st = lstatSync(path.join(dir, r));
      if (st.isDirectory()) {
        out[`${r}/`] = 'dir';
        walk(r);
      } else out[r] = st.isSymbolicLink() ? 'link' : sha256(readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return out;
}
