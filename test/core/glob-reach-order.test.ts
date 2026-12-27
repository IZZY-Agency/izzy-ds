// Review 2 of #330: the steps the excludes may take are spent in one order, so the same tree gives the same gaps whatever order the
// file system lists it in. The folders and links are real; only the order of each listing is turned round here.
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { walkRepo } from '../../src/core/glob.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';

const order = vi.hoisted(() => ({ back: false }));
vi.mock('node:fs/promises', async (original) => {
  const fsp = await original<typeof import('node:fs/promises')>();
  const readdir = async (...a: Parameters<typeof fsp.readdir>) => {
    const entries = ((await fsp.readdir(...a)) as unknown as { name: string }[]).sort((x, y) => (x.name < y.name ? -1 : 1));
    return order.back ? entries.reverse() : entries;
  };
  return { ...fsp, readdir };
});

const N = 1000;
const names = (of: (n: string) => string) => Array.from({ length: N }, (_, i) => of(String(i).padStart(3, '0')));
const globs = Array.from({ length: 200 }, (_, i) => `src/**/*${i}.css`);
const exclude = [...Array.from({ length: 199 }, (_, i) => `src/*/no${i}/**/*.css`), 'src/*/**/*.css']; // the last takes out every match

let root: string;
beforeEach(() => {
  root = realpathSync.native(tempDir('izzy-order-'));
  mkdirSync(path.join(root, 'src'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The same gaps in either order of the listing: those last by path, as the steps are spent on the first. */
async function expectOneAnswer(paths: string[]) {
  const gapsOf = async (back: boolean) => {
    order.back = back;
    return (await walkRepo(root, globs, exclude, { linkedFolders: true })).gaps.map((g) => g.path).sort();
  };
  const [forth, back] = [await gapsOf(false), await gapsOf(true)];
  expect(back).toEqual(forth);
  expect(forth.length).toBeGreaterThan(0);
  expect(forth.length).toBeLessThan(N);
  expect(forth).toEqual(paths.slice(N - forth.length));
}

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('more closed folders than the steps are enough for', async () => {
  const folders = names((n) => `src/f${n}`);
  for (const f of folders) mkdirSync(path.join(root, f), { mode: 0 });
  try {
    await expectOneAnswer(folders);
  } finally {
    for (const f of folders) chmodSync(path.join(root, f), 0o755);
  }
}, limit(30_000));

it.skipIf(process.platform === 'win32')('more links of a name no path can hold than the steps are enough for', async () => {
  const links = names((n) => `src/o\\${n}`);
  mkdirSync(path.join(root, 'shared'));
  for (const l of links) symlinkSync('../shared', path.join(root, l));
  await expectOneAnswer(links);
}, limit(30_000));
