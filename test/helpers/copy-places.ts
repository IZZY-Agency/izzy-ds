// Where the contract test on a device has the run's files copied to a second time (issue #258): below the app's build
// folder, as the reader takes repo-relative paths only.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './temp.js';

/**
 * Gives a new repo-relative folder at each call, below one new folder of this invocation alone, which is removed after the
 * test, or after the file (temp.ts). The build folder must exist.
 */
export function copyPlaces(root: string, buildDir: string): () => string {
  const own = path.basename(tempDir('izzy-ds-copies-', path.join(root, buildDir)));
  let n = 0;
  return () => {
    const place = `${buildDir}/${own}/${++n}`;
    mkdirSync(path.join(root, place));
    return place;
  };
}
