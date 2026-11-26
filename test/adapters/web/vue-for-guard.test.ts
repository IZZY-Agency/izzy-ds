// Hardening row 5: @vue/compiler-core 3.5.44's own `forAliasRE` takes cubic time on a v-for value with a long run of
// whitespace (probed: 300 spaces 26 ms, 600 spaces 170 ms, 2,000 spaces 1.7 s, 8,000 spaces about 95 s; the same with
// `&#32;`, `&Tab;`, newlines, `v-for.x` and `v-for:a`; `V-FOR`, `v-if` and `v-slot` are not affected). izzy-ds screened
// no value, so a check hung. The hang itself is the scaling family 'vue: a v-for value of whitespace' (a child with a
// time cap); here, what the guard says and what it leaves alone. Every template below is a test input.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { parseTemplate } from '../../../src/adapters/web/source/templates/index.js';
import { forAliasMatches, longForValue, MAX_FOR_SPACE_RUN, MAX_FOR_UNMATCHED } from '../../../src/adapters/web/source/templates/vue.js';
import { leastOf, logCost } from '../../helpers/cpu.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const project: WebProject = { ...classifyProject({}, {}), root: repoRoot, dir: repoRoot };
const sfc = (attribute: string) => `<script setup>\nconst items = [];\n</script>\n<template>\n  <li ${attribute}>x</li>\n</template>\n`;

describe('a v-for value Vue would take super-linear time on', () => {
  it('8,000 spaces is an error unit naming the file and line, at once', async () => {
    await expect(parseTemplate('A.vue', sfc(`v-for="a${' '.repeat(8000)}x"`), project)).rejects.toThrow(/^A\.vue:5: v-for value too long or malformed to parse safely/);
    // its CPU time after a warm-up, logged: a hang guard only (round 3, finding 5: no wall bound in a timing test)
    const cost = await leastOf(() => parseTemplate('A.vue', sfc(`v-for="a${' '.repeat(8000)}x"`), project).catch((err: Error) => err.message));
    logCost('vue: a v-for value of 8,000 spaces', cost);
    expect(cost.cpu).toBeLessThan(2000);
  });
  it.each([
    ['spaces', ' '.repeat(MAX_FOR_SPACE_RUN + 1)],
    ['newlines and tabs', '\n\t'.repeat(MAX_FOR_SPACE_RUN)],
    ['non-breaking spaces', ' '.repeat(MAX_FOR_SPACE_RUN + 1)],
    ['character references', '&#32;'.repeat(MAX_FOR_SPACE_RUN + 1)],
    ['named references', '&Tab;'.repeat(MAX_FOR_SPACE_RUN + 1)],
    ['spaces between references', ' &#32;'.repeat(MAX_FOR_SPACE_RUN)],
  ])('a run of %s past the limit is refused', (_label, run) => {
    expect(longForValue(sfc(`v-for="a${run}x"`))).toBe(5);
  });
  it.each([
    ['single quotes', (run: string) => `v-for='a${run}x'`],
    ['a modifier', (run: string) => `v-for.x="a${run}x"`],
    ['an argument', (run: string) => `v-for:a="a${run}x"`],
    ['spaces around the equals sign', (run: string) => `v-for = "a${run}x"`],
    ['a newline before the attribute', (run: string) => `\n    v-for="a${run}x"`],
  ])('written with %s', (_label, attribute) => {
    expect(longForValue(sfc(attribute(' '.repeat(MAX_FOR_SPACE_RUN + 1))))).not.toBeNull();
  });
  it('a later v-for is found past an earlier ordinary one, with its own line', () => {
    const text = `<template>\n<i v-for="a in b"></i>\n<i v-for="c in d"></i>\n<i v-for="e${' '.repeat(MAX_FOR_SPACE_RUN + 1)}f"></i>\n</template>\n`;
    expect(longForValue(text)).toBe(4);
  });
});

describe('every ordinary v-for still parses', () => {
  it.each([
    'v-for="item in items"',
    'v-for="(item, i) in items"',
    'v-for="{ id, name } of items"',
    'v-for="(value, key, index) in object"',
    'v-for="n in 10"',
    "v-for='item in items'",
    `v-for="item\n${' '.repeat(80)}in items"`,
    `v-for="${' '.repeat(MAX_FOR_SPACE_RUN)}item in items"`,
    `v-for="item in${' &#32;'.repeat(100)} items"`,
    'v-for="item in items" :key="item.id"',
  ])('%s', async (attribute) => {
    expect(longForValue(sfc(attribute))).toBeNull();
    await expect(parseTemplate('A.vue', sfc(attribute), project)).resolves.toMatchObject({ kind: 'vue' });
  });
  it('a long run outside a v-for, and an attribute that is no v-for, are left alone', () => {
    const run = ' '.repeat(MAX_FOR_SPACE_RUN + 1);
    expect(longForValue(sfc(`v-if="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`v-slot="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`data-v-for="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`:v-for="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`v-format="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`V-FOR="a${run}b"`))).toBeNull();
    expect(longForValue(sfc(`v-for=unquoted`))).toBeNull();
  });
});

// Round 3, finding 6: Vue's forAliasRE is quadratic on a value it doesn't match, whatever its whitespace (r3/probes)
describe('a v-for value with no alias Vue\'s pattern can match', () => {
  const vueAlias = /([\s\S]*?)\s+(?:in|of)\s+(\S[\s\S]*)/; // @vue/compiler-core 3.5.44's forAliasRE
  it('is an error unit past MAX_FOR_UNMATCHED characters: the review\'s 100,000 characters of `a `', async () => {
    await expect(parseTemplate('A.vue', sfc(`v-for="${'a '.repeat(50_000)}"`), project)).rejects.toThrow(/^A\.vue:5: v-for value too long or malformed to parse safely \(.*more than 4,096 characters with no `in` or `of` alias/);
    expect(longForValue(sfc(`v-for="${'ab '.repeat(1_400)}"`))).toBe(5);
    expect(longForValue(sfc(`v-for="${'a'.repeat(MAX_FOR_UNMATCHED + 1)}"`))).toBe(5);
  });
  it('is read at the limit, and a long value with an alias is read', async () => {
    expect(longForValue(sfc(`v-for="${'a'.repeat(MAX_FOR_UNMATCHED)}"`))).toBeNull();
    const long = `v-for="x in [${'1, '.repeat(5_000)}2]"`;
    expect(longForValue(sfc(long))).toBeNull();
    await expect(parseTemplate('A.vue', sfc(long), project)).resolves.toMatchObject({ kind: 'vue' });
    expect(longForValue(sfc(`v-for="(item, i) of ${'a.'.repeat(4_000)}b"`))).toBeNull();
  });
  it('matches only what Vue\'s pattern surely matches once the references are decoded', () => {
    for (const v of ['a in b', 'a of b', '(a, i) in list', 'a\tin\nb', ' in b', 'a in  &amp;b']) expect(forAliasMatches(v), v).toBe(true);
    // no whitespace before or after, nothing after, only a reference after (it might be a space), a reference for the space
    for (const v of ['ain b', 'a inb', 'a in ', 'a in   ', 'a in &#32;', 'a&#32;in b', 'a in&#32;b', 'inb', '']) expect(forAliasMatches(v), v).toBe(false);
  });
  it('never calls a value matched that Vue\'s pattern does not match, on every short value of its pieces', () => {
    const pieces = [' ', 'a', 'i', 'n', 'o', 'f', '&#32;', '&amp;', '\t'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const decode = (v: string) => v.replace(/&#32;/g, ' ').replace(/&amp;/g, '&');
    for (let n = 0; n < 20_000; n++) {
      const v = Array.from({ length: 1 + Math.floor(next() * 10) }, () => pieces[Math.floor(next() * pieces.length)]).join('');
      if (forAliasMatches(v)) expect(vueAlias.test(decode(v)), JSON.stringify(v)).toBe(true);
    }
  });
});

