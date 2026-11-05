// PR #16 round 8 (rows 1, 5 and 12): how deep a script or an Astro file nests, read before a native parser recurses over
// it. Every text below is a test input.
import { describe, expect, it } from 'vitest';
import { scriptNesting } from '../../../../src/adapters/web/source/templates/nesting.js';
import { astroNesting } from '../../../../src/adapters/web/source/templates/astro.js';

describe('scriptNesting', () => {
  it('counts brackets and JSX elements, each closer closing only its own opener', () => {
    expect(scriptNesting(`export const A = ${'('.repeat(6000)}1${')'.repeat(6000)};`, false)).toBe(6000);
    expect(scriptNesting(`const a = [${'{ b: ['.repeat(10)}1${'] }'.repeat(10)}];`, false)).toBe(21);
    expect(scriptNesting(`export const A = () => ${'<i>'.repeat(3000)}${'</i>'.repeat(3000)};`, true)).toBe(3000);
    expect(scriptNesting('const a = ((1]]]]] + 2));', false)).toBe(2);
  });

  it("never reads a string's, template literal's, comment's or regular expression's brackets", () => {
    // each `(` of real code nests; the `)` in the string, comment or regular expression closes nothing
    expect(scriptNesting(`f(${"(')'".repeat(3000)}${')'.repeat(3000)})`, false)).toBe(3001);
    expect(scriptNesting(`f(${'(")"'.repeat(3000)}${')'.repeat(3000)})`, false)).toBe(3001);
    // a template literal's `${…}` is a level of its own
    expect(scriptNesting(`f(${'(`)${a}`'.repeat(3000)}${')'.repeat(3000)})`, false)).toBe(3002);
    expect(scriptNesting(`f(${'(/*)*/'.repeat(3000)}${')'.repeat(3000)})`, false)).toBe(3001);
    expect(scriptNesting(`f(${'(/)/'.repeat(3000)}${')'.repeat(3000)})`, false)).toBe(3001);
    // after an if's `)`, a `/` starts a regular expression; after a value's, it divides
    expect(scriptNesting('if (a) /}/.test(b); {{{}}}', false)).toBe(3);
    expect(scriptNesting('const c = (a) / (b) / ((c));', false)).toBe(2);
  });

  it("reads JSX children as text, where only `{…}` and elements nest, and a text's brackets close only its own", () => {
    expect(scriptNesting("const a = <p>Don't ( [ </p>; const b = (((1)));", true)).toBe(3);
    expect(scriptNesting(`const a = <p>${')'.repeat(50)}{(((1)))}</p>;`, true)).toBe(5);
    // a type argument, not JSX: after a name, `<` compares or types
    expect(scriptNesting('const r: Array<Row> = f<T>(x);', true)).toBe(1);
  });

  it('reads every script of this repository well inside the limit', async () => {
    const { execFileSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const files = execFileSync('git', ['ls-files', 'src/**/*.ts', 'test/**/*.ts'], { encoding: 'utf8' }).trim().split('\n');
    const deepest = Math.max(...files.map((f) => scriptNesting(readFileSync(f, 'utf8'), false)));
    expect(deepest).toBeLessThan(50);
  });
});

describe('astroNesting', () => {
  const deep = (tag: string, n: number) => `${`<${tag}>`.repeat(n)}${`</${tag}>`.repeat(n)}`;

  it('nests every opening tag that is neither void nor self-closing, with no implicit closing', () => {
    expect(astroNesting('<p>'.repeat(6000))).toBe(6000);
    expect(astroNesting(`<ul>${'<li>x'.repeat(3000)}</ul>`)).toBe(3001);
    expect(astroNesting(deep('div', 1999))).toBe(1999);
    expect(astroNesting(`<p>${'<br>'.repeat(5000)}${'<Comp />'.repeat(5000)}</p>`)).toBe(2);
    expect(astroNesting(`<ul>${'<li>x</li>'.repeat(5000)}</ul>`)).toBe(2);
    // a close tag closes only the innermost element, and only one of its name: a stray `</p>` closes no `<div>`
    expect(astroNesting(`${'<div></p>'.repeat(3000)}${'</div>'.repeat(3000)}`)).toBe(3000);
    expect(astroNesting(`<b>${'<div></b>'.repeat(3000)}`)).toBe(3001);
  });

  it('skips the frontmatter, comments and raw text, but counts their code where the compiler parses it', () => {
    const frontmatter = `---\n${Array.from({ length: 2001 }, (_, i) => `const r${i}: Array<Row> = [];\n`).join('')}---\n`;
    expect(astroNesting(`${frontmatter}<p>x</p>`)).toBe(1);
    expect(astroNesting(`<!-- ${'<p>'.repeat(100)} --><p>x</p>`)).toBe(1);
    expect(astroNesting(`<style>${'.a{'.repeat(3000)}${'}'.repeat(3000)}</style>`)).toBe(1);
    expect(astroNesting(`---\nconst a = ${'('.repeat(3000)}1${')'.repeat(3000)};\n---\n<p>x</p>`)).toBe(3000);
    expect(astroNesting(`<script>const a = ${'['.repeat(3000)}1${']'.repeat(3000)};</script>`)).toBe(3001);
  });

  it("nests an expression's elements and brackets, and an attribute expression's inside its element", () => {
    // an expression is a level of its own
    expect(astroNesting(`<div>{${deep('p', 3000)}}</div>`)).toBe(3002);
    expect(astroNesting(`<div>{${'('.repeat(3000)}1${')'.repeat(3000)}}</div>`)).toBe(3002);
    expect(astroNesting(`${'<d a={'.repeat(3000)}1${'}></d>'.repeat(3000)}`)).toBe(6000);
    // a close in an expression's string closes nothing outside it
    expect(astroNesting(`${'<p>'.repeat(10)}{'</p></p></p>'}<i>x</i>`)).toBe(11);
  });

  // PR #16 round 9, row 2 (Codex): Astro reads `<BR>`, `<SCRIPT>` and `<Foo.Bar>` as components, whose children nest
  it("is void or raw text only by HTML's exact lowercase name: any other spelling is a component, which nests", () => {
    for (const tag of ['BR', 'Br', 'INPUT', 'Img', 'Foo.Bar', 'svg:br']) expect(astroNesting(deep(tag, 3000)), tag).toBe(3000);
    for (const tag of ['SCRIPT', 'Script', 'STYLE', 'Style']) expect(astroNesting(`<${tag}>${deep('i', 3000)}</${tag}>`), tag).toBe(3001);
    // HTML's own names: a void element never nests, and raw text holds no elements
    expect(astroNesting(`<p>${'<br>'.repeat(5000)}${'<input class="a">'.repeat(5000)}</p>`)).toBe(2);
    expect(astroNesting(`<script>${deep('i', 3000)}</script>`)).toBe(1);
    expect(astroNesting(`<style>${deep('i', 3000)}</style>`)).toBe(1);
  });

  // PR #16 round 10, row 17 (the confirm review's X16): @astrojs/compiler-rs closes a lowercase <script> only at
  // `</script>` in that case (probed: `<script>a</SCRIPT>` then 6,000 nested <i> parse as script text, with no crash), so
  // reading the uppercase close counts the elements after it: more than the compiler nests, the ruled safe side
  it('closes raw text at a close tag in any case, which over-counts what the compiler nests', () => {
    expect(astroNesting(`<script>a</SCRIPT>${deep('i', 3000)}`)).toBe(3000);
    expect(astroNesting(`<style>a</STYLE>${deep('i', 3000)}`)).toBe(3000);
  });
});
