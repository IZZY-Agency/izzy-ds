import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'izzy-ds';

function isKitPackage(dir: string): boolean {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown } | null)?.name === PACKAGE_NAME;
  } catch {
    return false; // an unparsable package.json on the way up is skipped
  }
}

// The only place the kit finds its own files. Walks up from `from` (default: this module's directory,
// so it works from src/ and from the bundled dist/) to the nearest package.json named "izzy-ds".
export function packageRoot(from: string = fileURLToPath(new URL('.', import.meta.url))): string {
  let dir = resolve(from);
  for (;;) {
    if (isKitPackage(dir)) return realpathSync(dir);
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`izzy-ds package root not found from ${from}`);
    dir = parent;
  }
}
