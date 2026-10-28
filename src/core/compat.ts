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

// Compares the installed versions of the requested tools with compat.json. A null value or an absent key means not
// installed. Only own properties count, so `toString` or `__proto__` is never read off Object.prototype.
export function compareTools(installed: Record<string, string | null>, compat: Compat, tools: string[]): CompatIssue[] {
  const issues: CompatIssue[] = [];
  for (const tool of tools) {
    const expected = Object.hasOwn(compat.tools, tool) ? compat.tools[tool] : undefined;
    if (expected === undefined) throw new Error(`tool not in compat: ${tool}`);
    const found = (Object.hasOwn(installed, tool) ? installed[tool] : null) ?? null;
    if (found !== expected) issues.push({ tool, expected, installed: found });
  }
  return issues;
}
