// PR #76 review 1, E01: the example app's pages render the same bytes on every build, whatever the date, so the
// committed screenshots stay valid in a later year. No source file under examples/izzy/web/src reads the clock or a
// random source; a value that looks like one (the footer's year) is content.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';

const src = path.join(packageRoot(), 'examples/izzy/web/src');
const files = (readdirSync(src, { recursive: true }) as string[])
  .filter((f) => /\.(astro|ts|mts|mjs|js)$/.test(f))
  .map((f) => f.split(path.sep).join('/'));

describe('the example app is independent of the clock', () => {
  it('has source files to scan', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('reads neither the date nor a random source in any source file', () => {
    const uses = files.flatMap((f) => {
      const text = readFileSync(path.join(src, f), 'utf8');
      return /\bnew Date\b|\bDate\.now\b|\bMath\.random\b|\bperformance\.now\b|\brandomUUID\b/.test(text) ? [f] : [];
    });
    expect(uses).toEqual([]);
  });
});
