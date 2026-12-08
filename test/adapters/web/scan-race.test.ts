// T01 (PR #44 review 2): a folder swapped for a symlink out of the repository between the scan's discovery and its
// read is refused, because every read goes through safe-fs's contained read (readTextCapped → readContained →
// resolveInside, a realpath that must stay inside the root). The folders and files are test inputs.
import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../helpers/temp.js';

const swap = vi.hoisted(() => ({ after: null as null | (() => void) }));
vi.mock('../../../src/core/glob.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/glob.js')>();
  return {
    ...actual,
    expandRepoGlobs: async (...args: Parameters<typeof actual.expandRepoGlobs>) => {
      const found = await actual.expandRepoGlobs(...args);
      swap.after?.(); // between discovery and the first read
      return found;
    },
  };
});
const { collectWebScan } = await import('../../../src/adapters/web/scan.js');

describe('T01: a folder swapped for an outward symlink after discovery', () => {
  it('is never read through', async () => {
    const outside = realpathSync(tempDir('izzy-web-scan-outside-'));
    writeFileSync(path.join(outside, 'x.css'), '.a { margin-left: 1px }\n');
    const dir = realpathSync(tempDir('izzy-web-scan-race-'));
    writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"astro":"7.4.2"}}');
    mkdirSync(path.join(dir, 'app'));
    writeFileSync(path.join(dir, 'app/x.css'), '.a { color: red }\n');
    swap.after = () => {
      renameSync(path.join(dir, 'app'), path.join(dir, 'app-moved'));
      symlinkSync(outside, path.join(dir, 'app'));
    };
    const facts = await collectWebScan(dir);
    swap.after = null;
    expect(facts.physicalByFile).toEqual(new Map());
    expect(facts.values).toEqual([]);
    expect(facts.unreadable.map((u) => u.file)).toEqual(['app/x.css']);
  });
});
