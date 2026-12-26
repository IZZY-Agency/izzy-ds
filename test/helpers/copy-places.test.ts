import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyPlaces } from './copy-places.js';
import { removeFileTemps, tempDir } from './temp.js';

// review 1 of #259, finding 5: the contract test removed a fixed folder it had not made
describe('copyPlaces', () => {
  let root: string;
  beforeAll(() => {
    root = tempDir('izzy-ds-places-');
    mkdirSync(path.join(root, 'app/build/izzy-ds-copies'), { recursive: true });
    writeFileSync(path.join(root, 'app/build/izzy-ds-copies/theirs.txt'), 'a file of somebody else');
  });

  let first: string;
  it('gives each invocation folders of its own, and removes nothing it did not make', () => {
    const [one, two] = [copyPlaces(root, 'app/build'), copyPlaces(root, 'app/build')];
    first = one();
    const all = [first, one(), two(), two()];
    expect(new Set(all).size).toBe(4);
    for (const place of all) {
      expect(place.startsWith('app/build/')).toBe(true);
      expect(readdirSync(path.join(root, place))).toEqual([]);
    }
    expect(existsSync(path.join(root, 'app/build/izzy-ds-copies/theirs.txt'))).toBe(true);
  });

  it('they are gone once the invocation ends, and only they', () => {
    expect(existsSync(path.join(root, first))).toBe(false);
    expect(readdirSync(path.join(root, 'app/build'))).toEqual(['izzy-ds-copies']);
  });

  afterAll(removeFileTemps);
});
