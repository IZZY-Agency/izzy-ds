// walkRepo's skipNames (PR #44 review 2, T18): a folder with one of these names is pruned at every depth during
// the walk, never listed, dot entries under it included. readdir calls are counted through a mock of node:fs/promises.
// The folders are test inputs.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../helpers/temp.js';

const listed = vi.hoisted(() => ({ dirs: [] as string[] }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (async (p: string, opts: unknown) => {
      listed.dirs.push(String(p));
      return (actual.readdir as (p: string, o: unknown) => Promise<unknown>)(p, opts);
    }) as typeof actual.readdir,
  };
});
const { walkRepo } = await import('../../src/core/glob.js');

describe('walkRepo skipNames', () => {
  it('prunes a named folder at every depth without listing it', async () => {
    const dir = realpathSync.native(tempDir('izzy-glob-skip-'));
    for (const rel of ['a/dist/.cache/x.json', 'a/b/build/y.json', 'dist/z.json', 'a/keep.json']) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), '{}');
    }
    listed.dirs = [];
    expect(await walkRepo(dir, ['**/*.json'], [], { skipNames: ['dist', 'build'] })).toEqual({ files: ['a/keep.json'], links: [], gaps: [] });
    expect(listed.dirs.filter((d) => /[/\\](?:dist|build)(?:[/\\]|$)/.test(d.slice(dir.length)))).toEqual([]);
  });
});
