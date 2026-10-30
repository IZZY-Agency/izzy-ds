// How a compat error says to install a tool (W1 Next.js run, L2: it said what was wrong, not how to fix it). The web
// tools are npm packages, installed at their exact compat version in packageDir, with the package manager whose
// lockfile is nearest from packageDir up to the repo root (npm without one). Plans 5 and 6 give their own platforms'
// hints; until then an iOS or Android compat error carries none.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Platform } from '../core/types.js';

// Lockfile → the command that adds an exact dev dependency. In this order when one folder holds several.
const MANAGERS: readonly [string, string][] = [
  ['package-lock.json', 'npm install --save-dev --save-exact'],
  ['pnpm-lock.yaml', 'pnpm add -D -E'],
  ['yarn.lock', 'yarn add -D -E'],
  ['bun.lock', 'bun add -d -E'],
  ['bun.lockb', 'bun add -d -E'],
];
const DEFAULT_ADD = MANAGERS[0]![1];

const isFile = (file: string) => stat(file).then((s) => s.isFile(), () => false);

// packageDir, then each folder above it, up to the repo root ('.').
function folders(packageDir: string): string[] {
  const out: string[] = [];
  for (let dir = packageDir; ; dir = path.posix.dirname(dir)) {
    out.push(dir);
    if (dir === '.' || dir === '/' || dir === '') return out;
  }
}

async function addCommand(root: string, packageDir: string): Promise<string> {
  for (const dir of folders(packageDir)) {
    for (const [lockfile, add] of MANAGERS) if (await isFile(path.join(root, dir, lockfile))) return add;
  }
  return DEFAULT_ADD;
}

/** `install it in <packageDir>: <add command> <tool>@<version>` for a web tool, '' for any other platform's (a hint, for withHint). */
export async function installHint(platform: Platform, root: string, packageDir: string, tool: string, version: string): Promise<string> {
  if (platform !== 'web') return '';
  return `install it in ${packageDir}: ${await addCommand(root, packageDir)} ${tool}@${version}`;
}
