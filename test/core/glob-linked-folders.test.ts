// Issue #252: with `linkedFolders`, the walk also answers the symbolic links it did not enter where one of its globs could
// match below; `files`, `links` and `gaps` are the same with and without it. The files are test inputs.
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { walkRepo, type WalkOptions } from '../../src/core/glob.js';
import { tempDir } from '../helpers/temp.js';

let root: string;
beforeEach(() => {
  root = realpathSync.native(tempDir('izzy-linked-folders-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const file = (rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), '');
};
const link = (target: string, rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  symlinkSync(target, path.join(root, rel));
};
const folders = async (globs: string[], exclude: string[] = [], options: WalkOptions = {}) =>
  (await walkRepo(root, globs, exclude, { ...options, linkedFolders: true })).linkedFolders;

describe.skipIf(process.platform === 'win32')('walkRepo with linkedFolders', () => {
  it('names a linked folder a glob could match below, beside the linked file, and changes nothing else', async () => {
    file('shared/bad.css');
    file('src/a.css');
    link('../shared/bad.css', 'src/linked.css');
    link('../shared', 'src/linkeddir');
    const plain = await walkRepo(root, ['src/**/*.css']);
    expect(plain).toEqual({ files: ['src/a.css'], links: ['src/linked.css'], gaps: [] });
    expect(Object.keys(plain)).toEqual(['files', 'links', 'gaps']);
    expect(await walkRepo(root, ['src/**/*.css'], [], { linkedFolders: true })).toEqual({ ...plain, linkedFolders: ['src/linkeddir'] });
  });

  it("names a glob's own start folder, or one on the way to it, when that is the link", async () => {
    file('elsewhere/lib/b.css');
    link('elsewhere', 'src');
    expect(await folders(['src/**/*.css'])).toEqual(['src']);
    expect(await folders(['src/lib/deep/*.css', 'src/lib/*.css'])).toEqual(['src']);
  });

  it('says nothing of a linked folder no glob reaches, one an exclude takes out, and one the walk never enters', async () => {
    file('shared/bad.css');
    file('src/a.css');
    for (const at of ['src/out', 'docs/linked', 'src/node_modules', 'src/skipped', 'src/.dot']) link(path.join(root, 'shared'), at);
    expect(await folders(['src/**/*.css'], ['src/out/**'], { skipNames: ['skipped'] })).toEqual([]);
    expect(await folders(['src/*.css'])).toEqual([]);
    expect(await folders(['src/out/*.css'], ['src/out/**'])).toEqual([]);
    expect(await folders(['src/skipped/*.css', 'src/node_modules/*.css'], [], { skipNames: ['skipped'] })).toEqual([]);
    expect(await folders(['src/*/*.css'], [], { rejectsIn: (dir) => dir !== 'src/out' })).toEqual(['src/out']);
  });

  it('a link to a file is no folder; one whose target cannot be told counts; one the globs match too is in both lists', async () => {
    file('shared/bad.css');
    link('../shared/bad.css', 'src/README');
    link('../gone', 'src/dangling');
    link('../shared', 'src/theme.css');
    link('../shared/bad.css', 'src/file.css');
    link('../gone', 'src/gone.css');
    const walk = await walkRepo(root, ['src/**/*.css'], [], { linkedFolders: true });
    expect(walk.linkedFolders).toEqual(['src/dangling', 'src/gone.css', 'src/theme.css']);
    expect(walk.links).toEqual(['src/file.css', 'src/gone.css', 'src/theme.css']);
    expect((await walkRepo(root, ['src/*.css'], [], { linkedFolders: true })).linkedFolders).toEqual([]); // nothing below them is matched
  });
});
