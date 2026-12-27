// What this machine's volume does with one name in its two Unicode forms: a test input made in the temp folder.
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../helpers/temp.js';

/** Whether a folder made under one Unicode form of its name is found under the other (macOS), or the two are two names (most Linux volumes). */
export function formsAreOne(): boolean {
  const dir = tempDir('izzy-ds-unicode-');
  mkdirSync(path.join(dir, 'E\u0301cran'));
  return existsSync(path.join(dir, '\u00c9cran'));
}
