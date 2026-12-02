// PR #16 rounds 7 to 9 (rows 0, 11 and 13; round 9, row 7): how the code paths the motion rules added or changed scale.
// Each input family (scaling-child.mjs: templates in every framework, stylesheets through the stylelint plugin's reading,
// Tailwind class lists and @apply) runs at about 50 KB and 200 KB in a child with a 256 MB heap. A run is timed whole:
// parseTemplate with its nesting guards, the scan, the split of Tailwind's compiled output and the judging, every part
// izzy-ds's own; only third-party parsing stays outside the timer (each framework parser's own call, memoised after one
// real call, and Tailwind's compile). Each family must:
// - exit normally, its run giving a count, or the error unit a tool's refusal gives (REFUSED);
// - finish 200 KB in under 2 s of its thread's CPU time, what a user waits, with its wall time only a hang guard at 5 s,
//   over five times CI's wall median for the heaviest family (round 15, row 7: CI's CPU median for it is about 480 ms,
//   `tailwind: many arbitrary variants`; each row prints the large run's wall ms last);
// - take under 8 times as long at 4 times the size (quadratic work takes 16), in the child's thread CPU time, which other
//   processes on a loaded machine don't stretch; asserted only where 200 KB takes 20 ms or more, since below that a
//   measure is mostly noise. Each time is the minimum of five measures, the steadiest under load, the sizes measured in
//   turn;
// - spend most of its timed work in code with izzy-ds's own on the stack (a CPU profile's share of the samples in code; the
//   garbage collector's, on no code's stack, are counted apart).
// Every input is a test input built in the child.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHILD = fileURLToPath(new URL('./scaling-child.mjs', import.meta.url));
const SIZES = [50_000, 200_000];
const FAMILIES = [
  'html: deep nesting', 'html: implicitly closed tags', 'html: many attributes', 'html: duplicate attributes',
  'html: long class list', 'html: long attribute value', 'html: many declarations', 'html: entity-heavy attributes',
  'html: multi-code-point entities', 'html: long transition list', 'jsx: deep nesting', 'jsx: deeper than oxc reads',
  'jsx: many attributes', 'jsx: duplicate attributes', 'jsx: long class list', 'jsx: many holes',
  'jsx: joined strings', 'jsx: style object', 'jsx: many custom properties', 'jsx: long attribute value',
  'jsx: template-literal styles beside a marker-like comment', 'jsx: many template-literal styles',
  'jsx: nested literal arrays, past the guard', 'jsx: shared style objects', 'jsx: chained concat',
  'jsx: mixed + and concat chain', 'vue: deep nesting', 'vue: implicitly closed tags',
  'vue: many attributes', 'vue: long class list', 'vue: many holes', 'vue: many declarations',
  'vue: entity-heavy attributes', 'vue: multi-code-point entities',
  'vue: template-literal styles beside a marker-like comment', 'vue: nested literal arrays, past the guard', 'vue: long script block',
  'svelte: deep nesting', 'svelte: deeper than its parser reads', 'svelte: implicitly closed tags',
  'svelte: many attributes', 'svelte: more attributes than Svelte reads', 'svelte: many elements of many attributes',
  'svelte: attributes holding braces and quotes', 'svelte: many script tags', 'svelte: text expressions with braces and quotes', 'svelte: long class list', 'svelte: many holes in a class',
  'svelte: many holes in a style', 'svelte: long attribute value', 'svelte: entity-heavy attributes',
  'svelte: multi-code-point entities', 'astro: deep nesting', 'astro: deeper than the compiler can parse',
  'astro: implicitly closed tags', 'astro: uppercase void-name components', 'astro: frontmatter type arguments', 'astro: many attributes',
  'astro: duplicate attributes', 'astro: long class list', 'astro: many holes', 'css: deep nesting',
  'css: many declarations', 'css: many blocks', 'css: long values', 'css: long transition lists',
  'css: long whitespace runs', 'css: long selectors', 'css: quoted selectors', 'css: long attribute selectors',
  'css: variant chains', 'css: comments and escapes in selectors', 'selector: escapes before comments',
  'selector: one long comment', 'selector: unclosed comment', 'selector: unclosed string', 'selector: strings with escapes',
  'selector: nth, lang and dir arguments',
  'scss: deep nesting', 'scss: many blocks with @at-root and interpolation', 'less: deep nesting',
  'markup: many style attributes and blocks', 'markup: deep nesting with style attributes', 'tailwind: many classes',
  'tailwind: variant-prefixed classes', 'tailwind: long slot chains', 'tailwind: many arbitrary variants',
  'tailwind: quoted arbitrary selectors', 'tailwind: many variant stacks', 'tailwind: nested literal arrays, read',
  'tailwind: many @apply blocks', 'tailwind: one long @apply', 'tailwind: sibling @apply rules',
  'tailwind: nested @apply rules', 'tailwind: many var() references', 'tailwind: many @property rules',
  'keyframes: many range selectors', 'keyframes: commented range selectors', 'scope: long prelude lists',
  'scope: deep parentheses in a prelude', 'scope: comments around to', 'css: many @scope rules', 'tailwind: nested @property rules',
  'tailwind: a fallback cycle', 'tailwind: substitution boundaries', 'tokens: whitespace at join boundaries',
  'jsx: nested helper calls', 'jsx: helpers in a touching join operand', 'jsx: nested template holes', 'jsx: touching helpers in touching template holes', 'css: long @layer names',
  'catalog: deep nesting with long keys', 'catalog: wide catalogs', 'tailwind: repeated setters of one custom property',
  'jsx: helper template holes',
  'value: many function names', 'value: many escaped function names and url()s',
  'jsx: a long assignment chain', 'jsx: a long chain of arrow functions', 'jsx: many statements of operators',
  'jsx: statements of operators without semicolons', 'jsx: operators ending lines of one statement', 'astro: a long chain in the frontmatter', 'astro: a long chain in a markup expression', 'astro: a long chain in an attribute expression',
  'vue: a v-for value of whitespace', 'vue: a v-for value with no alias', 'vue: a long v-for value with an alias', 'vue: many v-for values', 'vue: many v-for values with long runs under the limit',
  'vue: many v-for attributes without a closing quote',
  "less: parse through the kit's syntax", "less: quoted comments through the kit's syntax",
  'stylelint: a warning in every declaration', 'stylelint: warnings deep in a nesting',
];
// The families past a tool's own limit, and the error unit each ends in: a refusal, never a crash or a hang.
const REFUSED: Record<string, RegExp> = {
  'svelte: deeper than its parser reads': /^error: A\.svelte: nested too deeply for Svelte's parser, which runs out of stack past a few hundred levels/,
  'svelte: more attributes than Svelte reads': /^error: A\.svelte: the element at line 1 has more than 10,000 attributes, on which Svelte's parser takes quadratic time/,
  'svelte: many script tags': /^error: A component can have a single top-level/,
  'astro: deeper than the compiler can parse': /^error: elements and brackets nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'astro: implicitly closed tags': /^error: elements and brackets nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'astro: uppercase void-name components': /^error: elements and brackets nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'vue: a v-for value of whitespace': /^error: A\.vue:1: v-for value too long or malformed to parse safely/,
  'vue: a v-for value with no alias': /^error: A\.vue:1: v-for value too long or malformed to parse safely/,
  'jsx: a long assignment chain': /^error: chained operators and keywords nest more than 28,000 deep, which oxc-parser can't parse without crashing/,
  'jsx: a long chain of arrow functions': /^error: chained operators and keywords nest more than 28,000 deep, which oxc-parser can't parse without crashing/,
  'astro: a long chain in the frontmatter': /^error: chained operators and keywords nest more than 28,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'astro: a long chain in a markup expression': /^error: chained operators and keywords nest more than 28,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'astro: a long chain in an attribute expression': /^error: chained operators and keywords nest more than 28,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
  'jsx: deeper than oxc reads': /^error: brackets and elements nest more than 2,000 deep, which oxc-parser can't parse without crashing/,
  'jsx: nested literal arrays, past the guard': /^error: brackets and elements nest more than 2,000 deep, which oxc-parser can't parse without crashing/,
};
// A refusal that is the third-party parser's own (Svelte's recursion): no code of izzy-ds runs, so no share is asked of it.
const NOT_OURS = new Set(['svelte: deeper than its parser reads']);

describe('rows 0 and 11: every motion code path scales sub-quadratically, in a 256 MB child', () => {
  it.each(FAMILIES)('%s', (family) => {
    type Run = { bytes: number; ms: number; wall: number; out: number | string };
    type Child = { runs: Run[]; share: { inclusive: number; self: number; gc: number; harness: number } };
    const measureChild = (): Child => {
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', CHILD, family, SIZES.join(',')], { encoding: 'utf8', timeout: 150_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 });
      expect(child.signal, family).toBeNull();
      expect(child.status, `${family}: ${child.stderr.slice(0, 600)}`).toBe(0);
      return JSON.parse(child.stdout.trim().split('\n').pop()!) as Child;
    };
    // The ratio is the least of up to three child runs (CI on d9bb97e, web job: `svelte: many elements of many attributes`
    // measured 8.11, where this Mac measures 4.1 to 4.6 for its 4.14 times the bytes, linear; that run's 200 KB measure
    // took twice this Mac's while its 50 KB one took the same). On a shared runner a neighbour's load slows the larger
    // input's memory-bound runs more than the smaller one's, which fit in cache, and thread CPU time doesn't leave that
    // out; the five interleaved measures inside one child share that state, so a second child, later, is the independent
    // sample. Linear work at 4x the size gives 4; quadratic gives 16, over 8 in every child, so a real regression still
    // fails all three; a child is run again only while its ratio is 8 or more.
    let measuredChild = measureChild();
    const ratioOf = (c: Child) => c.runs[1]!.ms / c.runs[0]!.ms;
    for (let again = 0; again < 2 && measuredChild.runs[1]!.ms >= 20 && ratioOf(measuredChild) >= 8; again++) {
      console.log(`${family}: ratio ${ratioOf(measuredChild).toFixed(2)}, measured again in a new child`);
      const next = measureChild();
      if (ratioOf(next) < ratioOf(measuredChild)) measuredChild = next;
    }
    const { runs, share } = measuredChild;
    const [small, large] = runs as [Run, Run];
    const ratio = large.ms / small.ms;
    console.log(`| ${family} | ${small.bytes} | ${small.ms.toFixed(2)} | ${large.bytes} | ${large.ms.toFixed(2)} | ${ratio.toFixed(2)} | ${(share.inclusive * 100).toFixed(0)}% | ${(share.self * 100).toFixed(0)}% | ${(share.gc * 100).toFixed(0)}% | ${(share.harness * 100).toFixed(0)}% | ${String(large.out).slice(0, 48)} | ${large.wall.toFixed(2)} |`);
    expect(large.ms, family).toBeLessThan(2000);
    expect(large.wall, family).toBeLessThan(5000);
    if (large.ms >= 20) expect(ratio, family).toBeLessThan(8);
    // a family runs the motion code on the input, unless a tool refuses it at its own limit
    const refused = REFUSED[family];
    if (refused === undefined) for (const run of runs) expect(typeof run.out, `${family}: ${String(run.out)}`).toBe('number');
    else expect(String(large.out), family).toMatch(refused);
    // the instrument itself: a family's samples on this harness's own frames are code the profile could not map (round 3:
    // Node 24's concurrently compiled OSR code put all of `value: many function names` on its arrow), never izzy-ds's 0%
    expect(share.harness, `${family}: samples the profile put on the harness's own frames`).toBeLessThan(0.3);
    if (!NOT_OURS.has(family)) expect(share.inclusive, `${family}: its timed work in izzy-ds's code`).toBeGreaterThan(0.5);
  }, 300_000);
});
