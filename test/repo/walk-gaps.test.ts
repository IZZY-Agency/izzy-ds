// Issue #121: a walk answers what it could not look at (`gaps`), and no caller drops that in silence. A statement that
// calls walkRepo takes `gaps` from the answer and reads it, or the comment right above it says why nothing is said: `// gaps: <reason>`.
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

/**
 * The lines of `text` whose walkRepo call neither takes `gaps` nor has a `// gaps: <reason>` line above it. It reads the
 * text, not the syntax: a net for a caller that never names the gaps, no proof that they are used. It does not catch gaps
 * that are taken and dropped where the same name is read anywhere further down the file, in another function too.
 */
export function silentCalls(text: string): number[] {
  const lines = text.split('\n');
  return lines.flatMap((line, i) => {
    if (!/\bwalkRepo\(/.test(line) || /^\s*(?:\/\/|\*)/.test(line)) return [];
    // `gaps`, or its new name in the destructuring, is taken only when a later line, or the rest of this one, reads it
    const name = /\bgaps(?::\s*(\w+))?\b[^=]*\}\s*=\s*(?:[^;=]*\?\s*)?await walkRepo\(/.exec(line);
    const rest = [line.slice(line.indexOf('walkRepo(')), ...lines.slice(i + 1)].join('\n').replace(/\/\/.*$/gm, '');
    const taken = name !== null && new RegExp(`\\b${name[1] ?? 'gaps'}\\b`).test(rest);
    let top = i; // the first line of the comment right above, which may run over several
    while (/^\s*\/\//.test(lines[top - 1] ?? '')) top--;
    return taken || lines.slice(top, i).some((l) => /^\s*\/\/ gaps: \S+ \S+/.test(l)) ? [] : [i + 1];
  });
}

/** True when `text` can call the walker by a name `silentCalls` does not look for: imported or bound under another one. */
export const renamesWalk = (text: string): boolean =>
  /\bwalkRepo\s+as\b/.test(text) || /import\s+\*\s+as\s+\w+\s+from\s+'[^']*\/glob\.js'/.test(text) || /=\s*walkRepo\s*[;,)]/.test(text);

describe('no walk drops its gaps in silence', () => {
  it('the rule: the walker has one name, and gaps that are taken are read', () => {
    expect(renamesWalk("import { walkRepo as discover } from '../core/glob.js';")).toBe(true);
    expect(renamesWalk("import * as glob from '../../core/glob.js';")).toBe(true);
    expect(renamesWalk('const discover = walkRepo;')).toBe(true);
    expect(renamesWalk("import { walkRepo, type RepoGap } from '../core/glob.js';\nconst { files, gaps } = await walkRepo(root, globs);")).toBe(false);
    expect(silentCalls('const { files, gaps } = await walkRepo(root, globs);\nreturn files;')).toEqual([1]);
    expect(silentCalls('const { files, gaps: unread } = await walkRepo(root, globs);\nreturn { files, gaps };')).toEqual([1]);
    expect(silentCalls('const { files, gaps } = await walkRepo(root, globs);\nreturn files; // gaps')).toEqual([1]);
  });

  it('the rule: a call that takes gaps, or says why not on the line above', () => {
    expect(silentCalls('const { files, gaps } = await walkRepo(root, globs);\nsay(gaps);')).toEqual([]);
    expect(silentCalls('const { files, gaps: unread } = await walkRepo(root, globs);\nsay(unread);')).toEqual([]);
    expect(silentCalls('const { files, gaps } = all ? await walkRepo(root, globs) : none;\nsay(gaps);')).toEqual([]);
    expect(silentCalls('// gaps: the source stage names them\nconst { files } = await walkRepo(root, globs);')).toEqual([]);
    expect(silentCalls('const { files } = await walkRepo(root, globs); // no gaps')).toEqual([1]);
    expect(silentCalls('// gaps: the source stage names them,\n// in this same run\nconst { files } = await walkRepo(root, globs);')).toEqual([]);
    expect(silentCalls('// gaps:\nreturn (await walkRepo(root, globs)).files;')).toEqual([2]);
    expect(silentCalls('// gaps: said elsewhere\n\nconst { files } = await walkRepo(root, globs);')).toEqual([3]);
  });

  it('every walkRepo call in src/ keeps it', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.flatMap((f) => silentCalls(readFileSync(path.join(root, f), 'utf8')).map((n) => `${f}:${n}`))).toEqual([]);
  });

  it('no file in src/ imports or binds the walker under another name', () => {
    expect(sources.filter((f) => renamesWalk(readFileSync(path.join(root, f), 'utf8')))).toEqual([]);
  });

  it('expandRepoGlobs has only the callers not moved yet', () => {
    expect(sources.filter((f) => /\bexpandRepoGlobs\(/.test(readFileSync(path.join(root, f), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '')))).toEqual(NOT_MOVED);
  });
});
