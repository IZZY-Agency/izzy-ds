import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});
const mk = (): string => (tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'izzy-pr-'))));

describe('packageRoot', () => {
  it('finds this repo from the default location', () => {
    // this repo's root, found from this file rather than the cwd, so the test passes wherever vitest is started
    expect(packageRoot()).toBe(realpathSync.native(fileURLToPath(new URL('../..', import.meta.url))));
  });

  it('skips a nearer package with another name', () => {
    const t = mk();
    mkdirSync(join(t, 'a', 'b'), { recursive: true });
    // Test inputs: package names are not real packages.
    writeFileSync(join(t, 'a', 'package.json'), JSON.stringify({ name: 'other' }));
    writeFileSync(join(t, 'package.json'), JSON.stringify({ name: 'izzy-ds' }));
    expect(packageRoot(join(t, 'a', 'b'))).toBe(t);
  });

  it('skips an unparsable package.json', () => {
    const t = mk();
    mkdirSync(join(t, 'a'));
    writeFileSync(join(t, 'a', 'package.json'), '{ not json');
    writeFileSync(join(t, 'package.json'), JSON.stringify({ name: 'izzy-ds' })); // test input
    expect(packageRoot(join(t, 'a'))).toBe(t);
  });

  it('throws when no izzy-ds package is above', () => {
    const t = mk();
    expect(() => packageRoot(t)).toThrow(/izzy-ds package root not found from/);
  });
});
