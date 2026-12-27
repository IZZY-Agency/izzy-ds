// The links of a source walk as units, and the ones a scoped run answers for (issue #252). The paths are test inputs.
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { linksInScope, linkUnits, type SourceLink } from '../../src/check/links.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// The real lstatSync, but ENOENT for the paths a test puts here: a volume that keeps two Unicode forms of one name apart.
const absent = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const lstatSync = (...a: Parameters<typeof fs.lstatSync>) => {
    if (absent.has(String(a[0]))) throw Object.assign(new Error('ENOENT: test input'), { code: 'ENOENT' });
    return fs.lstatSync(...a);
  };
  return { ...fs, lstatSync };
});

const link = (path: string, folder = false, file = !folder): SourceLink => ({ path, file, folder });
const css = (f: string) => f.endsWith('.css');
const scope = (...files: string[]) => ({ all: false as const, files, components: [] });

describe('linksInScope', () => {
  const links = [link('src/E\u0301cran.css'), link('src/dir', true), link('src/dir2', true)];
  it('answers every link for the whole scope', () => {
    expect(linksInScope('/nowhere', links, { all: true }, css)).toEqual(links);
  });
  it('answers a link the scope names, in either Unicode form, and one a file of it lies below', () => {
    expect(linksInScope('/nowhere', links, scope('src/\u00c9cran.css'), css)).toEqual([links[0]]);
    expect(linksInScope('/nowhere', links, scope('src/dir'), css)).toEqual([links[1]]);
    const accented = link('src/e\u0301t\u00e9', true); // a folder's own name matches no file glob, so only the name tells
    expect(linksInScope('/nowhere', [accented], scope('src/\u00e9t\u00e9'), css)).toEqual([accented]);
    expect(linksInScope('/nowhere', links, scope('src/dir2/deep/a.css'), css)).toEqual([links[2]]);
    expect(linksInScope('/nowhere', links, scope('src/dir2/a.md', 'src/other.css'), css)).toEqual([]);
  });
});

// review 1 of #283, finding 2: an edited real file is not the link beside it whose name is the same letters in the other form
it('linksInScope: the other Unicode form is another entry where the file system shows it', async () => {
  const [split, composed] = ['src/cafe\u0301.css', 'src/caf\u00e9.css'];
  const root = await makeRepo({ [split]: '' });
  const named = (...files: string[]) => linksInScope(root, [link(split)], scope(...files), () => false).length;
  absent.add(path.join(root, composed));
  expect([named(composed), named(split), named(composed, split)]).toEqual([0, 1, 1]);
  absent.add(path.join(root, split)); // neither is there: nothing shows two entries
  expect(named(composed)).toBe(1);
  absent.clear();
  await removeRepo(root);
});

describe('linkUnits', () => {
  const remedy = (l: SourceLink, copy: SourceLink[] = []) => linkUnits('android', [l], copy).map((u) => /leave the link out \((.*?)\), and if/.exec(u.detail!)?.[1]);
  // review 1 of #283, finding 8: a regular file can be named `link:…`, and a link stays the same unit when a key is added
  it('gives a link one id whichever walk met it, never one a string file can have; the keys are in the detail', () => {
    const at = link('res/values/strings.xml');
    const cases = [linkUnits('android', [at]), linkUnits('android', [], [at]), linkUnits('android', [at], [at])];
    expect(cases.map((units) => units.map((u) => u.unit))).toEqual(Array(3).fill(['android:source:link:res/values/strings.xml']));
    expect(cases.map(([u]) => ['source', 'translations'].filter((k) => u!.detail!.includes(`platforms.android.${k}`)))).toEqual([['source'], ['translations'], ['source', 'translations']]);
  });

  // review 1 of #310, finding 5: `folder` says that a glob could match below the link, not always what it leads to, so the id
  // does not go by it
  it.each(['web', 'android', 'ios'] as const)('%s: one id for every link, whatever the globs make of its name', (platform) => {
    const at = 'a/Dir.swift';
    const both: SourceLink = { path: at, file: true, folder: true };
    for (const units of [linkUnits(platform, [link(at)]), linkUnits(platform, [link(at, true)]), linkUnits(platform, [both]), linkUnits(platform, [link(at)], [link(at, true)])]) {
      expect(units.map((u) => u.unit)).toEqual([`${platform}:source:link:${at}`]);
    }
  });

  it('a link that is a file to one walk and a folder to the other is said as both', () => {
    const at = 'res/values/x.xml';
    const [unit, ...rest] = linkUnits('android', [link(at)], [link(at, true)]);
    expect(rest).toEqual([]);
    expect(unit!.detail).toContain('so what it leads to is not checked through this link');
    expect(unit!.detail).toContain(`add ${at} and ${at}/** to platforms.android.generated, and narrow platforms.android.translations`);
  });

  it('names the config key that takes the link out: generated for a path a glob reads as it is, else a narrower glob', () => {
    expect(remedy(link('a/B.kt'))).toEqual(['add a/B.kt to platforms.android.generated']);
    expect(remedy(link('a/b', true))).toEqual(['add a/b/** to platforms.android.generated']);
    for (const odd of ['a/<component>/B.kt', 'a/v1..2.kt', 'a/{b}.kt']) expect(remedy(link(odd)), odd).toEqual(['narrow platforms.android.source']); // the config refuses the first two
    expect(remedy(link('a/[b]', true))).toEqual(['narrow platforms.android.source']);
    expect(remedy(link('a/[b]', true), [link('a/[b]', true)])).toEqual(['narrow platforms.android.source and platforms.android.translations']);
  });
});
