import { readFile } from 'node:fs/promises';
import path from 'node:path';

// A package name: `name` or `@scope/name`, nothing that climbs or is absolute.
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

// The directory of `name` in the nearest node_modules at or above `dir`, with its parsed package.json.
export async function findPackage(dir: string, name: string): Promise<{ dir: string; json: Record<string, unknown> } | null> {
  if (!PACKAGE_NAME.test(name)) return null;
  for (let cur = path.resolve(dir); ; cur = path.dirname(cur)) {
    const pkgDir = path.join(cur, 'node_modules', name);
    try {
      const json: unknown = JSON.parse(await readFile(path.join(pkgDir, 'package.json'), 'utf8'));
      if (json !== null && typeof json === 'object') return { dir: pkgDir, json: json as Record<string, unknown> };
    } catch {
      // not here: keep walking up
    }
    if (path.dirname(cur) === cur) return null;
  }
}

// Reads node_modules/<name>/package.json up the tree; it ignores `exports`, so a package that hides its manifest still counts.
export async function installedVersion(dir: string, name: string): Promise<string | null> {
  const found = await findPackage(dir, name);
  return typeof found?.json.version === 'string' ? found.json.version : null;
}
