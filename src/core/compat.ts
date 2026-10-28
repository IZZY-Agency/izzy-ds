import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { packageRoot } from './package-root.js';

export interface Compat {
  izzyDs: string; // package.json version
  tools: Record<string, string>; // tool name -> exact version
}
export interface CompatIssue {
  tool: string;
  expected: string;
  installed: string | null;
}

export async function loadCompat(): Promise<Compat> {
  return JSON.parse(await readFile(join(packageRoot(), 'compat.json'), 'utf8')) as Compat;
}

// Compares the installed versions of the requested tools with compat.json. A null value or an absent key means not installed.
export function compareTools(installed: Record<string, string | null>, compat: Compat, tools: string[]): CompatIssue[] {
  const issues: CompatIssue[] = [];
  for (const tool of tools) {
    const expected = compat.tools[tool];
    if (expected === undefined) throw new Error(`tool not in compat: ${tool}`);
    const found = installed[tool] ?? null;
    if (found !== expected) issues.push({ tool, expected, installed: found });
  }
  return issues;
}
