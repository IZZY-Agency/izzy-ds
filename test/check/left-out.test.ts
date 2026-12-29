// leftOutFiles (issue #328): a file is left out only where every walk whose globs match it leaves it out and says why. The rules
// here are test inputs; the platforms' own are held in their edit tests.
import { expect, it } from 'vitest';
import { leftOutFiles, type WalkRules } from '../../src/check/left-out.js';
import { tempDir } from '../helpers/temp.js';

const walk = (globs: string[], takes: boolean, why?: string): WalkRules => ({ globs, takes: () => takes, why: () => why });
const ask = (walks: WalkRules[], files = ['src/a.md']) => leftOutFiles({ root: tempDir('izzy-ds-left-out-'), run: {}, scope: { all: false, files, components: [] } }, walks);

it('a file is named only where no walk takes it and each gives a reason', () => {
  const [note, asset] = [walk(['src/**/*'], false, 'a note'), walk(['src/**/*'], false, 'an asset')];
  expect(ask([note, asset])).toEqual([{ file: 'src/a.md', why: 'a note, and an asset' }]);
  expect(ask([note, note])).toEqual([{ file: 'src/a.md', why: 'a note' }]);
  expect(ask([note, walk(['src/**/*'], true)])).toEqual([]); // the other walk reads it
  expect(ask([note, walk(['src/**/*'], false)])).toEqual([]); // the other walk can't say why
  expect(ask([note, walk(['docs/**/*'], true)])).toEqual([{ file: 'src/a.md', why: 'a note' }]); // no walk of this file
  expect(ask([walk(['docs/**/*'], false, 'a note')])).toEqual([]);
});
