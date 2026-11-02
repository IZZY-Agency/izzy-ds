// PR #16 round 7, row 0: how the code paths the motion rules added or changed scale. Each input family (scaling-child.mjs:
// templates in every framework, stylesheets through the stylelint plugin, Tailwind class lists and @apply) runs at about
// 50 KB and 200 KB in a child with a 256 MB heap. Each must exit normally, finish 200 KB in under 2 s, and take under 8
// times as long at 4 times the size (quadratic work would take 16), each time the median of three measures. Every input
// is a test input built in the child.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHILD = fileURLToPath(new URL('./scaling-child.mjs', import.meta.url));
const SIZES = [50_000, 200_000];
const FAMILIES = [
  'html: deep nesting', 'html: many attributes', 'html: duplicate attributes', 'html: long class list', 'html: long attribute value',
  'html: many declarations', 'html: entity-heavy text', 'html: long transition list',
  'jsx: deep nesting', 'jsx: many attributes', 'jsx: duplicate attributes', 'jsx: long class list', 'jsx: many holes', 'jsx: joined strings',
  'jsx: style object', 'jsx: many custom properties', 'jsx: long attribute value', 'jsx: entity-heavy text',
  'vue: deep nesting', 'vue: many attributes', 'vue: long class list', 'vue: many holes', 'vue: many declarations', 'vue: entity-heavy text',
  'svelte: deep nesting', 'svelte: deeper than its parser reads', 'svelte: many attributes', 'svelte: long class list', 'svelte: many holes in a class', 'svelte: many holes in a style',
  'svelte: long attribute value', 'svelte: entity-heavy text',
  'astro: deep nesting', 'astro: deeper than the compiler can parse', 'astro: many attributes', 'astro: duplicate attributes', 'astro: long class list',
  'astro: many holes', 'astro: entity-heavy text',
  'css: deep nesting', 'css: many declarations', 'css: many blocks', 'css: many blocks, through stylelint', 'css: long values', 'css: long transition lists', 'css: long whitespace runs',
  'css: long selectors', 'css: variant chains', 'scss: deep nesting', 'scss: many blocks with @at-root and interpolation', 'less: deep nesting',
  'markup: many style attributes', 'markup: deep nesting with style attributes',
  'tailwind: many classes', 'tailwind: long slot chains', 'tailwind: many arbitrary variants', 'tailwind: many variant stacks',
  'tailwind: many @apply blocks', 'tailwind: one long @apply',
];
// The families past a tool's own limit, and the error unit each ends in: a refusal, never a crash or a hang.
const REFUSED: Record<string, RegExp> = {
  'svelte: deeper than its parser reads': /^error: Maximum call stack size exceeded$/,
  'astro: deeper than the compiler can parse': /^error: elements nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/,
};

describe('row 0: every motion code path scales sub-quadratically, in a 256 MB child', () => {
  const table: string[] = [];
  it.each(FAMILIES)('%s', (family) => {
    const child = spawnSync(process.execPath, ['--max-old-space-size=256', CHILD, family, SIZES.join(',')], { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 });
    expect(child.signal, family).toBeNull();
    expect(child.status, `${family}: ${child.stderr.slice(0, 600)}`).toBe(0);
    type Run = { bytes: number; ms: number; out: number | string };
    const { runs } = JSON.parse(child.stdout.trim().split('\n').pop()!) as { runs: Run[] };
    const [small, large] = runs as [Run, Run];
    const ratio = large.ms / small.ms;
    table.push(`| ${family} | ${small.bytes} | ${small.ms.toFixed(2)} | ${large.bytes} | ${large.ms.toFixed(2)} | ${ratio.toFixed(2)} | ${child.status} | ${String(large.out).slice(0, 60)} |`);
    console.log(table.at(-1));
    expect(large.ms, family).toBeLessThan(2000);
    expect(ratio, family).toBeLessThan(8);
    // a family runs the motion code on the input, unless a tool refuses it at its own limit
    const refused = REFUSED[family];
    if (refused === undefined) for (const run of runs) expect(typeof run.out, `${family}: ${String(run.out)}`).toBe('number');
    else expect(String(large.out), family).toMatch(refused);
  }, 180_000);
});
