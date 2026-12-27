// The links of a source walk as units, and the ones a scoped run answers for (issue #252). The paths are test inputs.
import { describe, expect, it } from 'vitest';
import { linksInScope, linkUnits, type SourceLink } from '../../src/check/links.js';

const link = (path: string, folder = false): SourceLink => ({ path, folder });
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

describe('linkUnits', () => {
  const remedy = (l: SourceLink, copy: SourceLink[] = []) => linkUnits('android', [l], copy).map((u) => /leave the link out \((.*)\), then/.exec(u.detail!)?.[1]);
  it('names the config key that takes the link out: generated for a path a glob reads as it is, else a narrower glob', () => {
    expect(remedy(link('a/B.kt'))).toEqual(['add a/B.kt to platforms.android.generated']);
    expect(remedy(link('a/b', true))).toEqual(['add a/b/** to platforms.android.generated']);
    expect(remedy(link('a/[b]', true))).toEqual(['narrow platforms.android.source']);
    expect(remedy(link('a/[b]', true), [link('a/[b]', true)])).toEqual(['narrow platforms.android.source and platforms.android.translations']);
  });
});
