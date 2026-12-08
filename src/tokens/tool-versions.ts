import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import StyleDictionary from 'style-dictionary';
import { compareTools, loadCompat, type CompatIssue } from '../core/compat.js';

const TOOLS = ['style-dictionary', '@google/design.md'] as const;

// The package's `exports` lists only `.` and `./linter`, so its package.json can't be imported or resolved directly.
// Resolve the linter entry, then walk up to the nearest package.json named @google/design.md.
async function designMdVersion(): Promise<string | null> {
  let dir = path.dirname(fileURLToPath(import.meta.resolve('@google/design.md/linter')));
  for (;;) {
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
      if (pkg.name === '@google/design.md') return typeof pkg.version === 'string' ? pkg.version : null;
    } catch {
      // no readable package.json at this level: keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The installed versions of the tools the token engine drives. */
export async function tokenToolVersions(): Promise<Record<(typeof TOOLS)[number], string>> {
  const designMd = await designMdVersion();
  if (designMd === null) throw new Error('could not find the installed @google/design.md package.json');
  return { 'style-dictionary': StyleDictionary.VERSION, '@google/design.md': designMd };
}

/** Both tools compared with compat.json. */
export async function tokenToolIssues(): Promise<CompatIssue[]> {
  return compareTools(await tokenToolVersions(), await loadCompat(), [...TOOLS]);
}
