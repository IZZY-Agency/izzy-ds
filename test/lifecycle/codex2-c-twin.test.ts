// Codex re-check, round 2, group c (R4-13): on a case-sensitive disk two case-variant hard links are two entries that
// share an inode; the unlisted one is not an alias of the listed one, so sync deletes it and the home check names it. On
// a case-insensitive disk the unlisted spelling readdir shows is still the listed file's own name. Every file below is a
// test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fold } from '../../src/check/files.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { listedTwin, newListings } from '../../src/lifecycle/home/artifact.js';
import { skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function root(): string {
  const r = fs.realpathSync.native(tempDir('izzy-ds-twin-'));
  dirs.push(r);
  fs.mkdirSync(path.join(r, HOME_DIR, 'specs'), { recursive: true });
  return r;
}
const LISTED = `${HOME_DIR}/specs/Button.md`;
const OLD = `${HOME_DIR}/specs/button.md`;
const byFold = new Map([[fold(LISTED), LISTED]]);
const at = (r: string, rel: string) => path.join(r, ...rel.split('/'));
const caseInsensitive = (r: string) => {
  fs.writeFileSync(at(r, `${HOME_DIR}/probe.md`), '');
  const yes = fs.existsSync(at(r, `${HOME_DIR}/PROBE.md`));
  fs.rmSync(at(r, `${HOME_DIR}/probe.md`));
  return yes;
};

describe('listedTwin and hard links (R4-13)', () => {
  it('two case-variant hard links on a case-sensitive disk are two entries, not an alias', async (ctx) => {
    const r = root();
    if (caseInsensitive(r)) ctx.skip(); // the disk can't hold both names
    fs.writeFileSync(at(r, LISTED), '# Button (test input)\n');
    fs.linkSync(at(r, LISTED), at(r, OLD));
    expect(fs.statSync(at(r, LISTED)).ino).toBe(fs.statSync(at(r, OLD)).ino);
    expect(fs.readdirSync(at(r, `${HOME_DIR}/specs`)).sort()).toEqual(['Button.md', 'button.md']);
    expect(await listedTwin(r, OLD, byFold, newListings())).toBe(false);
  });

  it('on a case-insensitive disk the spelling readdir shows is the listed file itself', async (ctx) => {
    const r = root();
    if (!caseInsensitive(r)) skipOrFail(ctx, 'a case-sensitive disk has no alias to find');
    fs.writeFileSync(at(r, OLD), '# Button (test input)\n'); // stored as button.md, listed as Button.md
    expect(fs.readdirSync(at(r, `${HOME_DIR}/specs`))).toEqual(['button.md']);
    expect(await listedTwin(r, OLD, byFold, newListings())).toBe(true);
  });
});
