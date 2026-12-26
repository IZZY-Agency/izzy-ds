// File names, contents and bytes in this suite are test inputs.
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, createDigester } from '../../src/check/digest.js';
import { COMPONENT_PLACEHOLDER, fold, galleryGlobs, matchesAny } from '../../src/check/files.js';
import { walkRepo } from '../../src/core/glob.js';
import { readBytesSafe, sha256, UnsafePathError } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';

// Every export keeps its real implementation; the spies only count calls (readBytesSafe is what a digest reads with).
vi.mock(import('../../src/core/safe-fs.js'), { spy: true });

const noSymlinks = process.platform === 'win32'; // creating symlinks needs elevated rights on Windows

let tmp: string; // per-test scratch dir; `root` and everything "outside" it live here
let root: string;
beforeEach(async () => {
  tmp = tempDir('izzy-ds-files-');
  root = path.join(tmp, 'root');
  await mkdir(root);
  vi.mocked(readBytesSafe).mockClear();
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

// Creates each repo-relative file under `base` (default `root`).
async function files(entries: Record<string, string | Uint8Array>, base = root): Promise<void> {
  for (const [rel, body] of Object.entries(entries)) {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), body);
  }
}

describe('walkRepo, the graph\'s expansion', () => {
  const expandGlobs = async (at: string, globs: string[], exclude: string[] = []) => (await walkRepo(at, globs, exclude)).files;

  it('returns sorted POSIX file paths and never directories', async () => {
    await files({ 'src/b.tsx': 'b', 'src/a/c.tsx': 'c', 'src/dir.tsx/readme.md': 'not a tsx file', 'src/a/d.css': 'd' });
    expect(await expandGlobs(root, ['src/**/*.tsx'])).toEqual(['src/a/c.tsx', 'src/b.tsx']);
    expect(await expandGlobs(root, ['src/**/*.tsx', 'src/**/*.css'], ['src/a/**'])).toEqual(['src/b.tsx']);
    expect(await expandGlobs(root, [])).toEqual([]);
  });

  it('always excludes node_modules and .git', async () => {
    await files({ 'node_modules/x/a.ts': 'a', 'src/node_modules/y/b.ts': 'b', '.git/hooks/c.ts': 'c', 'src/d.ts': 'd' });
    expect(await expandGlobs(root, ['**/*.ts', 'node_modules/**', '.git/**', 'src/**'])).toEqual(['src/d.ts']);
  });

  it.skipIf(noSymlinks)('skips a symlink that resolves outside the root', async () => {
    const outside = path.join(tmp, 'outside');
    await files({ 'evil.ts': 'secret', 'dir/inner.ts': 'secret' }, outside);
    await files({ 'src/real.ts': 'real' });
    await symlink(path.join(outside, 'evil.ts'), path.join(root, 'src/evil.ts'));
    await symlink(path.join(outside, 'dir'), path.join(root, 'src/linked'));
    expect(await expandGlobs(root, ['src/**/*.ts', 'src/linked/**'])).toEqual(['src/real.ts']);
  });
});

describe('matchesAny', () => {
  it('matches with path.posix.matchesGlob semantics', () => {
    expect(matchesAny('src/components/Button.tsx', ['src/**/*.tsx'])).toBe(true);
    expect(matchesAny('src/components/Button.tsx', ['ios/**', 'src/components/*.tsx'])).toBe(true);
    expect(matchesAny('src/components/Button.css', ['src/**/*.tsx'])).toBe(false);
    expect(matchesAny('src/a.tsx', [])).toBe(false);
  });
});

// The web adapter's trust boundary matches node_modules folders with it: a case-insensitive disk opens a folder spelled
// with U+017F (long s) or U+212A (Kelvin sign) as the one spelled with s or k.
describe('fold', () => {
  it('folds U+017F to s and U+212A to k, case and normalisation alike', () => {
    expect(fold('node_module\u017f')).toBe('node_modules');
    expect(fold('\u212aeyv')).toBe('keyv');
    expect(fold('NODE_MODULES/Caf\u0065\u0301')).toBe('node_modules/caf\u00e9');
  });
});

describe('galleryGlobs', () => {
  it('splits component gallery globs from shared ones and fills in the name', () => {
    expect(COMPONENT_PLACEHOLDER).toBe('<component>');
    const globs = ['src/<component>.stories.tsx', 'Gallery/Root.swift'];
    expect(galleryGlobs(globs, 'Button')).toEqual(['src/Button.stories.tsx']);
    expect(galleryGlobs(globs, null)).toEqual(['Gallery/Root.swift']);
    expect(galleryGlobs(globs, '*')).toEqual(['src/*.stories.tsx']);
    expect(galleryGlobs(['g/<component>/<component>.kt'], 'Card')).toEqual(['g/Card/Card.kt']);
  });
});

describe('createDigester', () => {
  it("returns 'missing' for an absent file, equal digests for equal bytes, and reads each path once", async () => {
    await files({ 'a.txt': 'same\n', 'b.txt': 'same\n', 'c.txt': 'other\n', 'e.txt': 'e\n' });
    const d = createDigester(root);
    expect(await d('absent.txt')).toBe('missing');
    expect(await d('dir/absent.txt')).toBe('missing');
    expect(await d('a.txt')).toBe(sha256(new TextEncoder().encode('same\n')));
    expect(await d('a.txt')).toBe(await d('b.txt'));
    expect(await d('c.txt')).not.toBe(await d('a.txt'));
    await Promise.all([d('c.txt'), d('c.txt'), d('a.txt')]);
    const [e1, e2] = await Promise.all([d('e.txt'), d('e.txt')]); // concurrent first calls share one read
    expect(e1).toBe(e2);
    const reads = vi.mocked(readBytesSafe).mock.calls.map(([r, rel]) => `${r === root ? '' : '!'}${rel}`).sort();
    expect(reads).toEqual(['a.txt', 'absent.txt', 'b.txt', 'c.txt', 'dir/absent.txt', 'e.txt']);
  });

  it('hashes the raw bytes, never decoded text', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x41, 0x0a]); // not valid UTF-8
    await files({ 'raw.bin': bytes });
    const digest = await createDigester(root)('raw.bin');
    expect(digest).toBe(sha256(bytes));
    expect(digest).not.toBe(sha256(new TextDecoder().decode(bytes))); // decoding replaces the invalid bytes with U+FFFD
  });

  it.skipIf(noSymlinks)('refuses a symlink that resolves outside the root and an escaping path, without hashing them', async () => {
    await files({ 'secret.txt': 'secret\n' }, path.join(tmp, 'outside'));
    await mkdir(path.join(root, 'src'));
    await symlink(path.join(tmp, 'outside', 'secret.txt'), path.join(root, 'src/link.txt'));
    const d = createDigester(root);
    await expect(d('src/link.txt')).rejects.toBeInstanceOf(UnsafePathError);
    await expect(d('../outside/secret.txt')).rejects.toBeInstanceOf(UnsafePathError);
    await expect(d('/etc/hosts')).rejects.toBeInstanceOf(UnsafePathError);
  });
});

describe('canonicalJson', () => {
  it('is compact, with object keys sorted at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
    expect(canonicalJson({ tools: { stylelint: null, eslint: '9.0.0' }, inputs: [['b', 'x'], ['a', { z: 1, y: [2, 1] }]] })).toBe(
      '{"inputs":[["b","x"],["a",{"y":[2,1],"z":1}]],"tools":{"eslint":"9.0.0","stylelint":null}}',
    );
    // integer-like keys sort as strings too, unlike a plain object's own key order
    expect(canonicalJson({ 10: 'a', 9: 'b', x: undefined })).toBe('{"10":"a","9":"b"}');
    expect(canonicalJson(['é', 1.5, true, null])).toBe('["é",1.5,true,null]');
  });
});
