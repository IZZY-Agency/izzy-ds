import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { CACHE_DIR, cacheKey, cacheUse, readCache, writeCache } from '../../src/check/cache.js';
import { UNJUDGED_MOST } from '../../src/core/unjudged.js';
import { readTextSafe, sha256, writeFileSafe } from '../../src/core/safe-fs.js';
import type { CheckUnitResult } from '../../src/core/types.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// All values below are test inputs.
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRepo));
});
async function repo(): Promise<string> {
  const r = await makeRepo({});
  roots.push(r);
  return r;
}

const D1 = sha256('inputs-1');
const D2 = sha256('inputs-2');
const KEY = cacheKey('web', 'Button', 'pr');
const PASS: CheckUnitResult = { unit: 'web:rendered:Button/default@izzy,light,ltr,default,en', scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] };
const FAIL: CheckUnitResult = {
  unit: 'web:rendered:Button/disabled@izzy,dark,rtl,largest,en',
  scope: 'web',
  stage: 'rendered',
  outcome: 'fail',
  findings: [
    {
      rule: 'web/a11y',
      scope: 'web',
      stage: 'rendered',
      message: 'low contrast',
      render: { component: 'Button', state: 'disabled', config: { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'en' }, element: 'button', check: 'a11y' },
    },
  ],
};
const rel = (k: string): string => `${CACHE_DIR}/rendered/${sha256(k).slice('sha256:'.length, 'sha256:'.length + 32)}.json`;

describe('rendered-result cache', () => {
  it('write then read with the same digest returns the results', async () => {
    const root = await repo();
    expect(await writeCache(root, KEY, D1, [PASS, FAIL])).toBe(true);
    expect(await readCache(root, KEY, D1)).toEqual([PASS, FAIL]);
  });

  it('a different digest misses, and so does a different key', async () => {
    const root = await repo();
    await writeCache(root, KEY, D1, [PASS]);
    expect(await readCache(root, KEY, D2)).toBeNull();
    expect(await readCache(root, cacheKey('web', 'Button', 'edit'), D1)).toBeNull();
    expect(await readCache(root, cacheKey('ios', 'Button', 'pr'), D1)).toBeNull();
    expect(await readCache(root, cacheKey('web', 'Card', 'pr'), D1)).toBeNull();
  });

  it('keys for different platform/subject/tier never collide', () => {
    const keys = new Set([cacheKey('web', 'Button', 'pr'), cacheKey('web', '@platform', 'pr'), cacheKey('ios', 'Button', 'pr'), cacheKey('web', 'Button', 'edit'), cacheKey('web', 'Button:pr', 'pr')]);
    expect(keys.size).toBe(5);
  });

  // PR #37 review G01: an entry written before the screenshot repair command was stored with no --root (format 1) may
  // name the checkout it was written in; after the checkout moves with its cache, the report would keep the old path.
  // Format 2 entries hold only the stored form, so every format 1 entry is a miss, whatever its digest.
  it('ignores an entry in format 1, written before the stored screenshot command lost its --root', async () => {
    const root = await repo();
    const shot: CheckUnitResult = {
      ...FAIL,
      unit: `${FAIL.unit}#screenshot`,
      findings: [{
        ...FAIL.findings[0]!,
        rule: 'web/screenshot-missing',
        message: 'no committed screenshot Button-disabled.png; run ./node_modules/.bin/izzy-ds --root /old/checkout web update-screenshots on linux (the pinned CI image) and commit it',
      }],
    };
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 1, key: KEY, digest: D1, results: [shot] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
    expect(await writeCache(root, KEY, D1, [PASS])).toBe(true);
    expect((JSON.parse(await readTextSafe(root, rel(KEY))) as { version: number }).version).toBe(15);
    expect(await readCache(root, KEY, D1)).toEqual([PASS]);
  });

  // PR #60 review 2, F5: a format 3 entry may hold a Storybook story's old findings, one generic web/storybook-a11y per
  // violation with no element; the kit's version (compat.json izzyDs, in the digest) doesn't change between builds of one
  // release, so the digest alone can't tell them apart. Every format 3 entry is a miss.
  it('ignores an entry in format 3, written before Storybook violations named their rule and element', async () => {
    const root = await repo();
    const old: CheckUnitResult = {
      ...PASS, outcome: 'fail',
      findings: [{
        rule: 'web/storybook-a11y', scope: 'web', stage: 'rendered', file: 'src/Button.stories.tsx', // test input
        snippet: 'Elements must meet minimum color contrast ratio thresholds (color-contrast)',
        message: "addon-a11y reports a violation in this story, with parameters.a11y.test set to 'error': test input",
        render: { component: 'Button', state: 'default', config: { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' } },
      }],
    };
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 3, key: KEY, digest: D1, results: [old] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
    expect(await writeCache(root, KEY, D1, [PASS])).toBe(true);
    expect((JSON.parse(await readTextSafe(root, rel(KEY))) as { version: number }).version).toBe(15);
    expect(await readCache(root, KEY, D1)).toEqual([PASS]);
  });

  // #160 review 2, finding 2: a format 4 entry may hold one fail unit for an axe finding and a pseudo-locale check that
  // didn't run; suppressing the finding would pass the unit, and nothing in the digest changed. Every one is a miss.
  it("ignores an entry in format 4, written before a check that didn't run left the fail unit beside it", async () => {
    const root = await repo();
    const joined: CheckUnitResult = { ...FAIL, detail: 'pseudo-locale not loaded on this page' }; // test input
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 4, key: KEY, digest: D1, results: [joined] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
    expect(await writeCache(root, KEY, D1, [PASS])).toBe(true);
    expect((JSON.parse(await readTextSafe(root, rel(KEY))) as { version: number }).version).toBe(15);
    expect(await readCache(root, KEY, D1)).toEqual([PASS]);
  });

  // Issue #125: a format 5 entry holds a state's results from before its reflow was judged. Reused, the state would have
  // no `#reflow` unit, and nothing would say that the check never ran. Every one is a miss.
  it('ignores an entry in format 5, written before the reflow check', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 5, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #126: the same of a format 6 entry, from before the text spacing was judged.
  it('ignores an entry in format 6, written before the text spacing check', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 6, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #270: the same of a format 7 entry, from before axe ran at 320 px.
  it('ignores an entry in format 7, written before axe ran at 320 px', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 7, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #306: an older entry may hold a finding that was an artefact of the measurement, or lack the note on what couldn't
  // be judged.
  it('ignores an entry in format 7 or 8, written before the page walk was corrected', async () => {
    const root = await repo();
    for (const version of [7, 8]) {
      await writeFileSafe(root, rel(KEY), JSON.stringify({ version, key: KEY, digest: D1, results: [PASS] }));
      expect(await readCache(root, KEY, D1)).toBeNull();
    }
  });

  // Issue #321: the same of a format 9 entry.
  it('ignores an entry in format 9, written before the older faults of the page walk were corrected', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 9, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #324: a format 10 entry doesn't say what its unit left unjudged, and must not read as a unit that judged everything.
  it('ignores an entry in format 10, written before a unit said what it left unjudged', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 10, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #338: a format 11 entry may hold a finding for a loss of half a px, of a text of a font under 2 px.
  it('ignores an entry in format 11, written before a loss of half a px was no cut whatever the font', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 11, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #339: a format 12 entry may hold a pass of the check for hard-coded strings that missed the text of a form.
  it("ignores an entry in format 12, written before a form's text was read whatever its fields are named", async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 12, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #318: a format 13 entry may hold a pass whose hover step stopped half way, which reads as one that judged everything.
  it('ignores an entry in format 13, written before a result with a step left out was kept out of the cache', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 13, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  // Issue #340: a format 14 entry may hold a fail for content that shows, in a scrolling region that something cuts.
  it('ignores an entry in format 14, written before what scrolling brings into view was no longer cut with its region', async () => {
    const root = await repo();
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 14, key: KEY, digest: D1, results: [PASS] }));
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  it('bad JSON, a wrong key, version 14 or 16 and a bad shape all miss', async () => {
    const root = await repo();
    const good = { version: 15, key: KEY, digest: D1, results: [PASS] };
    const cases: string[] = [
      '{not json',
      '',
      JSON.stringify(good).slice(0, 40), // a real entry cut off mid-way
      JSON.stringify({ ...good, key: 'other' }),
      JSON.stringify({ ...good, version: 2 }), // format 2: may hold an unanswered '@platform' [] (PR #47 review W06)
      JSON.stringify({ ...good, version: 3 }), // format 3: may hold element-less Storybook findings (PR #60 review 2)
      JSON.stringify({ ...good, version: 4 }), // format 4: may hold a not-run check inside a fail unit (#160 review 2)
      JSON.stringify({ ...good, version: 5 }), // format 5: may lack a state's `#reflow` unit (issue #125)
      JSON.stringify({ ...good, version: 6 }), // format 6: may lack a state's `#text-spacing` unit (issue #126)
      JSON.stringify({ ...good, version: 7 }), // format 7: may lack a state's `#axe-320` unit (issue #270)
      JSON.stringify({ ...good, version: 8 }), // format 7 and 8: may hold a false failure of the page walk (issue #306)
      JSON.stringify({ ...good, version: 9 }), // format 9: the same (issue #321)
      JSON.stringify({ ...good, version: 10 }), // format 10: doesn't say what its unit left unjudged (issue #324)
      JSON.stringify({ ...good, version: 11 }), // format 11: may hold a false failure of a text under 2 px (issue #338)
      JSON.stringify({ ...good, version: 12 }), // format 12: may hold a pass that didn't read a form's text (issue #339)
      JSON.stringify({ ...good, version: 13 }), // format 13: may hold a pass whose hover step stopped half way (issue #318)
      JSON.stringify({ ...good, version: 14 }), // format 14: may hold a false failure of content in a region that is cut (issue #340)
      JSON.stringify({ ...good, version: 16 }),
      JSON.stringify({ ...good, results: [{ ...PASS, partial: true }] }),
      JSON.stringify({ ...good, results: [{ ...PASS, unjudged: [{ rule: 'r', why: 'w' }] }] }),
      JSON.stringify({ ...good, results: [{ unit: 'x' }] }),
      JSON.stringify({ ...good, results: [{ ...PASS, outcome: 'error' }] }),
      JSON.stringify({ ...good, results: [{ ...PASS, outcome: 'not-run' }] }),
      JSON.stringify([good]),
      'null',
    ];
    for (const text of cases) {
      await writeFileSafe(root, rel(KEY), text);
      expect(await readCache(root, KEY, D1), text).toBeNull();
    }
    await writeFileSafe(root, rel(KEY), JSON.stringify(good));
    expect(await readCache(root, KEY, D1)).toEqual([PASS]);
  });

  it('refuses __proto__, constructor and prototype keys anywhere in the file', async () => {
    const root = await repo();
    const base = `{"version":2,"key":${JSON.stringify(KEY)},"digest":${JSON.stringify(D1)},"results":[`;
    const unit = JSON.stringify(PASS);
    const poisoned = [
      `${base}${unit}],"__proto__":{"x":1}}`,
      `${base}${unit.slice(0, -1)},"__proto__":{"outcome":"pass"}}]}`,
      `${base}${unit.slice(0, -1)},"constructor":{"a":1}}]}`,
      `${base}${unit.slice(0, -1)},"prototype":{"a":1}}]}`,
      `${base}{"unit":"u","scope":"web","stage":"rendered","outcome":"fail","findings":[{"rule":"web/x","scope":"web","stage":"rendered","message":"m","render":{"component":"B","state":"s","config":{"brand":"b","appearance":"a","direction":"ltr","textSize":"default","locale":"en","__proto__":{}}}}]}]}`,
    ];
    for (const text of poisoned) {
      await writeFileSafe(root, rel(KEY), text);
      expect(await readCache(root, KEY, D1), text).toBeNull();
    }
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('refuses to write results carrying a forbidden key', async () => {
    const root = await repo();
    const evil = JSON.parse(`{"unit":"u","scope":"web","stage":"rendered","outcome":"pass","findings":[],"__proto__":{"a":1}}`) as CheckUnitResult;
    expect(await writeCache(root, KEY, D1, [evil])).toBe(false);
    await expect(readdir(path.join(root, CACHE_DIR, 'rendered'))).rejects.toThrow();
  });

  it("keeps a passing unit's advice", async () => {
    const root = await repo();
    const advised = { ...PASS, advice: 'test input: record it again' };
    expect(await writeCache(root, KEY, D1, [advised])).toBe(true);
    expect(await readCache(root, KEY, D1)).toEqual([advised]);
  });

  it('keeps what a unit left unjudged', async () => {
    const root = await repo();
    const left = [{ ...PASS, unjudged: [{ rule: 'web/reflow', why: 'test input', elements: ['body > a'], inside: true as const, unnamed: true as const, more: true as const }] }];
    expect(await writeCache(root, KEY, D1, left)).toBe(true);
    expect(await readCache(root, KEY, D1)).toEqual(left);
  });

  // review 1 of #345, finding 4: a stored entry holds no more than a check gives
  it('misses an entry whose unit lists more than a unit may', async () => {
    const root = await repo();
    const { items, name, why, size } = UNJUDGED_MOST;
    const group = (over: object) => ({ rule: 'web/reflow', why: 'w', elements: ['a'], ...over });
    const read = async (unjudged: object[]) => {
      await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 15, key: KEY, digest: D1, results: [{ ...PASS, unjudged }] }));
      return (await readCache(root, KEY, D1)) !== null;
    };
    const names = (n: number, length = 5) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(length, 'x'));
    expect([await read([group({ elements: ['x'.repeat(name)] })]), await read([group({ elements: ['x'.repeat(name + 1)] })])]).toEqual([true, false]);
    expect([await read([group({ why: 'x'.repeat(why) })]), await read([group({ why: 'x'.repeat(why + 1) })])]).toEqual([true, false]);
    expect([await read([group({ elements: names(items - 1) })]), await read([group({ elements: names(items) })])]).toEqual([true, false]);
    // elements and reasons count together, for each rule
    const [half, rest] = [group({ elements: names(100) }), group({ why: 'v', elements: names(99) })];
    expect([await read([half, rest]), await read([half, { ...rest, rule: 'web/text-spacing' }])]).toEqual([false, true]);
    const full = Math.floor(size / 1_000);
    expect([await read([group({ elements: names(full - 1, 1_000) })]), await read([group({ elements: names(full, 1_000) })])]).toEqual([true, false]);
  });

  it('results containing an error, a not-run or a partial result are not written (returns false, no file)', async () => {
    const root = await repo();
    for (const bad of [{ ...PASS, outcome: 'error' as const, detail: 'boom' }, { ...PASS, outcome: 'not-run' as const, detail: 'x', requires: 'ci-environment' as const }, { ...PASS, partial: true as const }]) {
      expect(await writeCache(root, KEY, D1, [PASS, bad])).toBe(false);
    }
    await expect(readdir(path.join(root, CACHE_DIR, 'rendered'))).rejects.toThrow();
    await expect(readdir(path.join(root, CACHE_DIR))).rejects.toThrow();
  });

  it('a failed write is false, not a throw (a directory sits where the file goes)', async () => {
    const root = await repo();
    await writeFileSafe(root, `${rel(KEY)}/blocker`, 'x');
    expect(await writeCache(root, KEY, D1, [PASS])).toBe(false);
    expect(await readCache(root, KEY, D1)).toBeNull();
  });

  it('an empty digest is never cached or hit', async () => {
    const root = await repo();
    expect(await writeCache(root, KEY, '', [PASS])).toBe(false);
    await writeFileSafe(root, rel(KEY), JSON.stringify({ version: 15, key: KEY, digest: '', results: [PASS] }));
    expect(await readCache(root, KEY, '')).toBeNull();
  });

  it('the file lands at .izzy-ds/cache/rendered/<32 hex>.json, and its name contains no colon', async () => {
    const root = await repo();
    await writeCache(root, KEY, D1, [PASS]);
    const names = await readdir(path.join(root, '.izzy-ds/cache/rendered'));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{32}\.json$/);
    expect(names[0]).not.toContain(':');
    expect(CACHE_DIR).toBe('.izzy-ds/cache');
    const stored = JSON.parse(await readTextSafe(root, rel(KEY))) as unknown;
    expect(stored).toEqual({ version: 15, key: KEY, digest: D1, results: [PASS] });
  });

  it('overwriting replaces the entry', async () => {
    const root = await repo();
    await writeCache(root, KEY, D1, [PASS]);
    await writeCache(root, KEY, D2, [FAIL]);
    expect(await readCache(root, KEY, D1)).toBeNull();
    expect(await readCache(root, KEY, D2)).toEqual([FAIL]);
  });
});

// The cache's git test lists from the work tree's top and matches folded segments: a case-insensitive disk checks
// `SITE/.izzy-ds/cache/…` out into `site/.izzy-ds/cache/`, and opens `.izzy-d\u017f` (U+017F, long s) as `.izzy-ds`.
// Index entries (update-index) stand for what such a checkout writes.
describe('cacheUse and what git tracks', () => {
  afterEach(() => vi.unstubAllEnvs());
  const tracked = async (entry: string, at: string): Promise<{ read: boolean; write: boolean; outcome: string | undefined }> => {
    isolateGit();
    const top = await repo();
    await writeFileSafe(top, 'site/a.txt', 'test input\n');
    initRepo(top);
    git(top, 'config', 'core.ignorecase', 'true');
    const blob = git(top, 'hash-object', '-w', 'site/a.txt').trim();
    git(top, 'update-index', '--add', '--cacheinfo', `100644,${blob},${entry}`);
    const { use, unit } = await cacheUse(path.join(top, at), {}, { read: true, write: true });
    return { ...use, outcome: unit?.outcome };
  };

  it.each([
    ['.izzy-d\u017f/cache/rendered/x.json', '.'],
    ['SITE/.izzy-ds/cache/rendered/x.json', 'site'],
  ])('a tracked %s turns the cache off for the root at %s', async (entry, at) => {
    expect(await tracked(entry, at)).toEqual({ read: false, write: false, outcome: 'not-run' });
  });

  it('a tracked cache file outside the root leaves its cache on', async () => {
    expect(await tracked('.izzy-ds/cache/rendered/x.json', 'site')).toEqual({ read: true, write: true, outcome: undefined });
  });
});
