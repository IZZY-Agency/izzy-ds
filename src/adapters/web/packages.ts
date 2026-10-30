import { readFile } from 'node:fs/promises';
import path from 'node:path';

// A package name: `name` or `@scope/name`, nothing that climbs or is absolute.
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** A bound on a package lookup: it never walks above `root`, and reads a package.json only when `allowed` lets it. */
export interface PackageBound {
  root: string;
  allowed: (file: string) => boolean;
}

/** A bounded lookup found a package whose package.json it may not read: `file` is that package.json. */
export class PackageReadRefused extends Error {
  readonly file: string;
  constructor(file: string) {
    super(`package.json read refused: ${file}`);
    this.name = 'PackageReadRefused';
    this.file = file;
  }
}

const inside = (root: string, dir: string) => {
  const rel = path.relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// The directory of `name` in the nearest node_modules at or above `dir`, with its parsed package.json. With a bound,
// the walk stops at `bound.root`, and a package.json `bound.allowed` refuses throws PackageReadRefused unread.
export async function findPackage(dir: string, name: string, bound?: PackageBound): Promise<{ dir: string; json: Record<string, unknown> } | null> {
  if (!PACKAGE_NAME.test(name)) return null;
  for (let cur = path.resolve(dir); ; cur = path.dirname(cur)) {
    if (bound !== undefined && !inside(bound.root, cur)) return null;
    const pkgDir = path.join(cur, 'node_modules', name);
    if (bound !== undefined && !bound.allowed(path.join(pkgDir, 'package.json'))) throw new PackageReadRefused(path.join(pkgDir, 'package.json'));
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
