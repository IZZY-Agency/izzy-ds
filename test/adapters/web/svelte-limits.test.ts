// Hardening row 7: svelte 5.57.2's parser (probed in child processes of 256 MB, `modern: true`) recurses over nesting and
// throws a bare RangeError past 250 to 500 levels, and checks an element's attributes for duplicates with an `includes`
// over a list (4,000 attributes: 89 ms; 8,000: 464 ms; 16,000: 1.1 s; 32,000: 6.7 s; the same for class directives).
// izzy-ds names the file and the limit for the first, and refuses an element past MAX_ATTRIBUTES before Svelte reads it for
// the second. Every component below is a test input.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { parseTemplate } from '../../../src/adapters/web/source/templates/index.js';
import { crowdedElement, loadSvelte, MAX_ATTRIBUTES } from '../../../src/adapters/web/source/templates/svelte.js';
import { leastOf, logCost } from '../../helpers/cpu.js';
import { tempDir } from '../../helpers/temp.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const project: WebProject = { ...classifyProject({}, {}), root: repoRoot, dir: repoRoot };
const attrs = (n: number, make = (i: number) => `data-a${i}="x"`) => Array.from({ length: n }, (_, i) => make(i)).join(' ');

describe('an element with too many attributes', () => {
  it('is an error unit naming the file, the line and the reason, at once', async () => {
    const text = `<script>\n  let a = 1;\n</script>\n\n<p ${attrs(MAX_ATTRIBUTES + 1)}></p>\n`;
    await expect(parseTemplate('A.svelte', text, project)).rejects.toThrow(/^A\.svelte: the element at line 5 has more than 10,000 attributes, on which Svelte's parser takes quadratic time; izzy-ds can't check this file$/);
    // its CPU time after a warm-up, logged: a hang guard only (the timeout is the other); the scan is linear in the text
    const cost = await leastOf(() => parseTemplate('A.svelte', text, project).catch((err: Error) => err.message));
    logCost('svelte: an element past the attribute limit', cost);
    expect(cost.cpu).toBeLessThan(2000);
  });
  it('is refused before the compiler is loaded (round 3, finding 5): in a project without Svelte too', async () => {
    const { mkdir, rm, writeFile } = await import('node:fs/promises');
    const dir = tempDir('izzy-svelte-none-');
    try {
      await mkdir(path.join(dir, '.izzy-ds'));
      await writeFile(path.join(dir, '.izzy-ds/config.json'), '{}');
      const bare: WebProject = { ...classifyProject({}, {}), root: dir, dir };
      await expect(loadSvelte(bare)).rejects.toThrow(); // no compiler there
      await expect(parseTemplate('A.svelte', `<p ${attrs(MAX_ATTRIBUTES + 1)}></p>\n`, bare)).rejects.toThrow(/^A\.svelte: the element at line 1 has more than 10,000 attributes/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it.each([
    ['attributes', (i: number) => `data-a${i}="x"`],
    ['bare attributes', (i: number) => `d${i}`],
    ['class directives', (i: number) => `class:c${i}={x}`],
    ['expression values', (i: number) => `data-a${i}={a > ${i} ? "x" : 'y'}`],
    ['shorthands and spreads', (i: number) => (i % 2 === 0 ? `{a${i}}` : `{...b${i}}`)],
    ['quoted values holding braces and a >', (i: number) => `title="{a > ${i} ? '}' : "<"}"`],
  ])('%s past the limit are refused', (_label, make) => {
    expect(crowdedElement(`<p ${attrs(MAX_ATTRIBUTES + 1, make)}></p>`)).toBe(0);
    expect(crowdedElement(`<div>\n<Comp ${attrs(MAX_ATTRIBUTES + 1, make)} />\n</div>`)).toBe(6);
  });
  it("reads a quoted value's expression whole: its own quotes and `>` end neither the value nor the tag", () => {
    // a `>` inside a string inside the braces would end the tag early, and its attributes would escape the count
    expect(crowdedElement(`<p a="{b ? ">" : 1}" ${attrs(MAX_ATTRIBUTES + 1)}></p>`)).toBe(0);
    expect(crowdedElement(`<p a={b ? '>' : "}"} ${attrs(MAX_ATTRIBUTES + 1)}></p>`)).toBe(0);
    expect(crowdedElement(`<p a="{ {x: '>'}.x }" ${attrs(MAX_ATTRIBUTES + 1)}></p>`)).toBe(0);
  });
  it('and at the limit, in several elements, or after other text, are not', () => {
    expect(crowdedElement(`<p ${attrs(MAX_ATTRIBUTES)}></p>`)).toBeNull();
    // many elements with many attributes each, in all far past the limit
    expect(crowdedElement(`${`<p ${attrs(2000)}></p>\n`.repeat(30)}`)).toBeNull();
    expect(crowdedElement(`{#if a > b}<p class="a">x</p>{:else}<i ${attrs(MAX_ATTRIBUTES)}/>{/if}`)).toBeNull();
  });
  // round 3, finding 4: Svelte reads raw text only in an element named exactly `script` or `style`, to `</script>` or
  // `</style>` (svelte 5.57.2, 1-parse/state/element.js); `<STYLE>` is a component, its children markup
  it('reads the children of <STYLE>, <Style> and <SCRIPT> as markup, as Svelte does', async () => {
    for (const tag of ['STYLE', 'Style', 'SCRIPT', 'Script']) {
      expect(crowdedElement(`<${tag}><p ${attrs(MAX_ATTRIBUTES + 1)}></p></${tag}>`), tag).toBe(tag.length + 2);
    }
    const compiler = await loadSvelte(project);
    const parsed = compiler.parse('<STYLE><p class="a"></p></STYLE>', { modern: true }) as unknown as { fragment: { nodes: { type: string; fragment?: { nodes: { type: string }[] } }[] } };
    expect(parsed.fragment.nodes[0]!.type).toBe('Component');
    expect(parsed.fragment.nodes[0]!.fragment!.nodes[0]!.type).toBe('RegularElement');
  });
  it('finds a style\'s close in the text itself: an `İ` before it moves no index', () => {
    const turkish = `<p>${'İ'.repeat(20)}</p>\n<style></style><p ${attrs(MAX_ATTRIBUTES + 1)}></p>`;
    expect(crowdedElement(turkish)).toBe(turkish.indexOf('<p ', 10));
    const script = `${'İ'.repeat(20)}<script>let a = 1;</script><p ${attrs(MAX_ATTRIBUTES + 1)}></p>`;
    expect(crowdedElement(script)).toBe(script.indexOf('<p '));
    // a raw text's own `</style ` or `</STYLE>` closes nothing: Svelte reads on to `</style>`
    expect(crowdedElement(`<style>\n</STYLE><p ${attrs(MAX_ATTRIBUTES + 1)}></p>\n</style>\n<p>x</p>`)).toBeNull();
    expect(crowdedElement(`<style>\n</style ><p ${attrs(MAX_ATTRIBUTES + 1)}></p>\n</style>\n<p>x</p>`)).toBeNull();
  });
  it('reads no script, style, comment or text expression as markup', () => {
    const many = ' x'.repeat(MAX_ATTRIBUTES + 5);
    expect(crowdedElement(`<script>\nfor (let i = 0; i < n; i++) {${many}}\n</script>\n<p>x</p>`)).toBeNull();
    expect(crowdedElement(`<style>\n a<b ${many} \n</style>\n<p>x</p>`)).toBeNull();
    expect(crowdedElement(`<!-- <p ${many}> -->\n<p>x</p>`)).toBeNull();
    expect(crowdedElement(`<p>{a < b ? 'x' : '<i ${many}'}</p>`)).toBeNull();
    expect(crowdedElement(`<p>a < b and c > d ${many}</p>`)).toBeNull();
    expect(crowdedElement(`<script lang="ts">const a: Array<Row> = []; ${'let b = 1;'.repeat(MAX_ATTRIBUTES)}</script><p>x</p>`)).toBeNull();
  });
});

describe('a component nested past what Svelte survives', () => {
  it.each([
    ['elements', (n: number) => `${'<i class="a">'.repeat(n)}${'</i>'.repeat(n)}\n`],
    ['blocks', (n: number) => `${'{#if a}'.repeat(n)}x${'{/if}'.repeat(n)}\n`],
    ['style rules', (n: number) => `<style>\n${'.a{'.repeat(n)}${'}'.repeat(n)}\n</style>\n`],
  ])('%s: an error unit naming the file, never a bare stack overflow', async (_label, make) => {
    await expect(parseTemplate('A.svelte', make(4000), project)).rejects.toThrow(/^A\.svelte: nested too deeply for Svelte's parser, which runs out of stack past a few hundred levels of elements, blocks, style rules or brackets; izzy-ds can't check this file$/);
  });
  it('a script of nested brackets: the same', async () => {
    await expect(parseTemplate('A.svelte', `<script>\nlet x = ${'('.repeat(4000)}1${')'.repeat(4000)};\n</script>\n`, project)).rejects.toThrow(/^A\.svelte: nested too deeply for Svelte's parser/);
  });
  it('an ordinary nesting still parses', async () => {
    await expect(parseTemplate('A.svelte', `${'<i class="a">'.repeat(60)}${'</i>'.repeat(60)}\n`, project)).resolves.toMatchObject({ kind: 'svelte' });
  });
});

describe('ordinary components are unchanged', () => {
  it('a component of many ordinary elements and one element with thousands of attributes parses', async () => {
    const text = `<script>\n  let a = 1;\n</script>\n<ul>\n${'  <li class="a" style="color: red">{a}</li>\n'.repeat(500)}</ul>\n<p ${attrs(3000)}></p>\n<style>\n.a { color: red; }\n</style>\n`;
    await expect(parseTemplate('A.svelte', text, project)).resolves.toMatchObject({ kind: 'svelte' });
  });
});
