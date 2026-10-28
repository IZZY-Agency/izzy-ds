import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'izzy-ds';

function isKitPackage(dir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown } | null)?.name === PACKAGE_NAME;
  } catch {
    return false; // a missing or unparsable package.json on the way up is skipped
  }
}

// The only place the kit finds its own files. Walks up from `from` (default: this module's directory,
// so it works from src/ and from the bundled dist/) to the nearest package.json named "izzy-ds". The result is the
// native real path, the same form safe-fs resolves to (on Windows the plain one can keep an 8.3 short name).
export function packageRoot(from: string = fileURLToPath(new URL('.', import.meta.url))): string {
  let dir = resolve(from);
  for (;;) {
    if (isKitPackage(dir)) return realpathSync.native(dir);
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`izzy-ds package root not found from ${from}`);
    dir = parent;
  }
}
