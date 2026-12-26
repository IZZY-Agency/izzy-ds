// Issue #121: a walk answers what it could not look at (`gaps`), and no caller drops that in silence. A statement that
// calls walkRepo takes `gaps` from the answer, or the line above it says why nothing is said: `// gaps: <reason>`.
// expandRepoGlobs, which drops them, is left only to the callers listed here; the list may only shrink.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';

const NOT_MOVED = [
  'src/adapters/android/kit-catalog.ts',
  'src/adapters/android/scan.ts',
  'src/adapters/ios/catalog/gate.ts',
  'src/adapters/ios/install/steps.ts',
  'src/adapters/ios/scan.ts',
  'src/adapters/ios/source/files.ts',
  'src/adapters/web/install.ts',
  'src/adapters/web/scan.ts',
  'src/lifecycle/defaults.ts',
  'src/lifecycle/home/artifact.ts',
  'src/lifecycle/setup.ts',
];

const root = packageRoot();
const sources = readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => `src/${f.split(path.sep).join('/')}`)
  .filter((f) => f !== 'src/core/glob.ts')
  .sort();

/** The lines of `text` whose walkRepo call neither takes `gaps` nor has a `// gaps: <reason>` line above it. */
export function silentCalls(text: string): number[] {
  const lines = text.split('\n');
  return lines.flatMap((line, i) => {
    if (!/\bwalkRepo\(/.test(line) || /^\s*(?:\/\/|\*)/.test(line)) return [];
    const taken = /\bgaps\b[^=]*\}\s*=\s*(?:[^;=]*\?\s*)?await walkRepo\(/.test(line);
    return taken || /^\s*\/\/ gaps: \S+ \S+/.test(lines[i - 1] ?? '') ? [] : [i + 1];
  });
}

describe('no walk drops its gaps in silence', () => {
  it('the rule: a call that takes gaps, or says why not on the line above', () => {
    expect(silentCalls('const { files, gaps } = await walkRepo(root, globs);')).toEqual([]);
    expect(silentCalls('const { files, gaps: unread } = await walkRepo(root, globs);')).toEqual([]);
    expect(silentCalls('const { files, gaps } = all ? await walkRepo(root, globs) : none;')).toEqual([]);
    expect(silentCalls('// gaps: the source stage names them\nconst { files } = await walkRepo(root, globs);')).toEqual([]);
    expect(silentCalls('const { files } = await walkRepo(root, globs); // no gaps')).toEqual([1]);
    expect(silentCalls('// gaps:\nreturn (await walkRepo(root, globs)).files;')).toEqual([2]);
    expect(silentCalls('// gaps: said elsewhere\n\nconst { files } = await walkRepo(root, globs);')).toEqual([3]);
  });

  it('every walkRepo call in src/ keeps it', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.flatMap((f) => silentCalls(readFileSync(path.join(root, f), 'utf8')).map((n) => `${f}:${n}`))).toEqual([]);
  });

  it('expandRepoGlobs has only the callers not moved yet', () => {
    expect(sources.filter((f) => /\bexpandRepoGlobs\(/.test(readFileSync(path.join(root, f), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '')))).toEqual(NOT_MOVED);
  });
});
