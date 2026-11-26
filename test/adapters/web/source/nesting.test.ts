// PR #16 round 8 (rows 1, 5 and 12): how deep a script or an Astro file nests, read before a native parser recurses over
// it. Every text below is a test input.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { threadCpuMs } from '../../../helpers/cpu.js';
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

// Hardening row 6: oxc-parser 0.155.0 aborts the process on more than a nest of brackets (PR #16 round 8: 5,270 `(`, 4,477
// `{a:` and about 18,000 nested JSX elements, all under the 2,000 bracket and element limit) and on a long chain of
// operators, which has no bracket to count: probed in child processes of 256 MB, tsx (red/row6-oxc-limits.txt). Every
// text below is a test input.
describe('scriptShape: the longest chain of operators', async () => {
  const { scriptShape, scriptRefusal, MAX_CHAIN, MAX_NESTING } = await import('../../../../src/adapters/web/source/templates/nesting.js');
  const { parseScript } = await import('../../../../src/adapters/web/source/templates/jsx.js');
  const { NestingError } = await import('../../../../src/adapters/web/source/templates/nesting.js');
  const chain = (code: string, jsx = false) => scriptShape(code, jsx).chain;

  // a light operator costs 1 (`+ - * / % & | ^ ~ ! >` and the keywords `as in instanceof typeof void delete keyof`), `=`, `?`
  // and `:` 5, `new await yield else` 5, the statement heads `if while for with do` 5 (round 3; the `if` of an `else if`
  // nothing more), and a `<` after a name 10
  it('weighs each operator character and operator keyword by how few of it oxc survives', () => {
    expect(chain('x = a + b * c;')).toBe(7);
    expect(chain('x = a === b;')).toBe(20);
    expect(chain('x = a ?? b;')).toBe(15);
    expect(chain('x = () => 1;')).toBe(11);
    expect(chain('x = await new A();')).toBe(15);
    expect(chain('x = a as T;')).toBe(6);
    expect(chain('if (a) {} else if (b) {} else {}')).toBe(15);
    expect(chain('type T = A<B>;')).toBe(5 + 10 + 1);
    expect(chain('const t = a < b;')).toBe(5 + 10);
  });

  it('starts again at `;`, at `,` and at a bracket level of its own', () => {
    expect(chain('a = 1; b = 2; c = 3;')).toBe(5);
    expect(chain('f(a = 1, b = 2, c = 3);')).toBe(5);
    expect(chain('x = [1, 2, 3].map((v) => v + 1);')).toBe(12); // the `=` here, and in the call's level the arrow's `=>` (6) and `+`
    expect(chain(`const o = { ${'a: 1, '.repeat(5000)} };`)).toBe(10);
    expect(chain(`f(${'a = 1; '.repeat(5000)})`)).toBe(5);
  });

  it('starts again at a line break that ends a statement, and goes on across one that does not', () => {
    expect(chain(`${'x = y\n'.repeat(5000)}`)).toBe(5);
    expect(chain(`${'const x = f(a)\n'.repeat(5000)}`)).toBe(5);
    // an operator ends or begins the line, a `.` begins it, or a keyword continues the statement: the same statement
    expect(chain('x = 1 +\n2 +\n3 +\n4;')).toBe(8);
    expect(chain('x = 1\n+ 2\n+ 3\n+ 4;')).toBe(8);
    expect(chain('x = a\n.b\n.c\n? d\n: e;')).toBe(15);
    expect(chain('if (a) x = 1\nelse if (b) x = 2\nelse x = 3\n')).toBe(30);
    expect(chain('x = a\nin b\ninstanceof C\nas D')).toBe(8);
  });

  it('never reads a string, template literal, comment or regular expression, or the text and tags of JSX', () => {
    expect(chain(`x = "${'+='.repeat(9000)}";`)).toBe(5);
    expect(chain(`x = '${'?:'.repeat(9000)}';`)).toBe(5);
    expect(chain(`x = \`${'!!'.repeat(9000)}\`;`)).toBe(5);
    expect(chain(`x = 1; /* ${'+'.repeat(9000)} */ // ${'+'.repeat(9000)}\n`)).toBe(5);
    expect(chain(`x = /${'+'.repeat(9000)}/;`)).toBe(5);
    expect(chain(`x = <p>${'a + b = c ? d : e '.repeat(900)}</p>;`, true)).toBe(5);
    // markup that is no code (an Astro script's raw text): a `<` after `>` is no type argument
    expect(chain('<i>'.repeat(6000))).toBe(6000);
  });

  // [name, the text of n of its repeats, the n at which oxc-parser 0.155.0 aborts (red/row6-oxc-limits.txt), the n just under
  // the guard]
  const SHAPES: [string, (n: number) => string, number, number][] = [
    ['an assignment chain', (n) => `${'a='.repeat(n)}1;`, 16_861, 5_500],
    ['a chain of arrow functions', (n) => `x = ${'()=>'.repeat(n)}1;`, 11_370, 4_500],
    ['a chain of conditionals', (n) => `x = ${'a?b:'.repeat(n)}c;`, 12_468, 2_700],
    ['a chain of unary operators', (n) => `x = ${'!'.repeat(n)}1;`, 58_587, 27_000],
    ['a chain of binary operators', (n) => `x = 1${'+1'.repeat(n)};`, 58_587, 27_000],
    ['a chain of string concatenations', (n) => `x = "a"${' + "a"'.repeat(n)};`, 58_587, 27_000],
    ['a chain of type assertions', (n) => `x = a${' as b'.repeat(n)};`, 58_587, 27_000],
    ['a chain of new', (n) => `x = ${'new '.repeat(n)}A;`, 21_009, 5_000],
    ['a chain of await', (n) => `async function f() { x = ${'await '.repeat(n)}1; }`, 37_602, 5_000],
    ['an else-if chain', (n) => `${'if (a) {} else '.repeat(n)}{}`, 26_377, 5_000],
    ['nested type arguments', (n) => `type T = ${'A<'.repeat(n)}B${'>'.repeat(n)};`, 5_758, 2_500],
    // round 3, finding 2 (r3/probes/oxc-shapes-e3071d7.txt): a `;` or `,` that once ended the chain, and statement heads
    ['an else-if chain of statements', (n) => `${'if (a) x; else '.repeat(n)}x;`, 26_125, 5_000],
    ['nested type arguments after a comma', (n) => `type T = ${'A<B, '.repeat(n)}C${'>'.repeat(n)};`, 5_750, 2_200],
    ['nested if heads', (n) => `${'if (a) '.repeat(n)}x;`, 26_125, 5_000],
    ['nested while heads', (n) => `${'while (a) '.repeat(n)}x;`, 26_125, 5_000],
    ['nested for heads', (n) => `${'for (;;) '.repeat(n)}x;`, 16_313, 5_000],
    ['nested do heads', (n) => `${'do '.repeat(n)}x;${' while (a);'.repeat(n)}`, 26_125, 5_000],
    ['nested labels', (n) => `${Array.from({ length: n }, (_, i) => `l${i}: `).join('')}x;`, 20_938, 5_000],
  ];

  it.each(SHAPES)('%s: at the abort it is refused, just under the guard it is not', (_name, make, dies, under) => {
    expect(chain(make(dies)), 'at the abort').toBeGreaterThan(MAX_CHAIN);
    expect(scriptRefusal(make(dies), false)).toEqual({ what: 'chained operators and keywords', limit: MAX_CHAIN });
    expect(chain(make(under)), 'just under').toBeLessThanOrEqual(MAX_CHAIN);
    expect(chain(make(under)), 'just under, close to the limit').toBeGreaterThan(MAX_CHAIN * 0.85);
    expect(scriptRefusal(make(under), false)).toBeNull();
  });

  it.each(SHAPES)('%s: the aborting file is an error, the process survives, and a file just under the guard parses', (_name, make, dies, under) => {
    expect(() => parseScript(make(dies), 'ts')).toThrow(NestingError);
    expect(() => parseScript(make(dies), 'ts')).toThrow(/^chained operators and keywords nest more than 28,000 deep, which oxc-parser can't parse without crashing/);
    expect(parseScript(make(under), 'ts').program).toBeDefined();
  });

  it('reads nested `with` heads (a sloppy script) as the other statement heads: oxc aborts at 26,125', () => {
    expect(scriptRefusal(`${'with (a) '.repeat(26_125)}x;`, false)).toEqual({ what: 'chained operators and keywords', limit: MAX_CHAIN });
    expect(chain(`${'with (a) '.repeat(5_000)}x;`)).toBeLessThanOrEqual(MAX_CHAIN);
  });

  it('keeps the chain across a `;` before `else`, past whitespace and comments, and ends it before any other word', () => {
    expect(chain('if (a) x = 1; else x = 2;')).toBe(20);
    expect(chain('if (a) x = 1; /* c */ // d\n else x = 2;')).toBe(20);
    expect(chain('if (a) x = 1; elsewhere = 2;')).toBe(10);
    expect(chain('if (a) x = 1; /* else */ y = 2;')).toBe(10);
  });

  it('keeps open type arguments across a `,`, and ends the chain at a `,` outside them', () => {
    expect(chain('type T = A<B, C>;')).toBe(5 + 10); // the `,` keeps the `<`'s 10, and the `>` adds 1
    expect(chain('type T = A<B, A<B, C>>;')).toBe(10 + 10 + 1 + 1);
    expect(chain('x = a < b, c = d;')).toBe(15);
    expect(chain('f(a<b, c>d, e)')).toBe(11); // a comparison pair: the `,` keeps its `<` until `)`
    expect(chain(`const o = { ${'a: 1, '.repeat(5000)} };`)).toBe(10);
  });

  it('ends a value at the `>` of plain type arguments before a line break, in TypeScript only', () => {
    const ts = (code: string) => scriptShape(code, false, true).chain;
    const members = `interface A {\n${'  items: Array<Item>\n'.repeat(3_000)}}\n`;
    expect(ts(members)).toBe(16);
    expect(ts(`type A = {\n${'  m: Map<K, V<W>>\n  n: Array<B[]>\n'.repeat(3_000)}}\n`)).toBeLessThan(40);
    // in JavaScript the same text is one comparison chain (oxc aborts at 29,125 lines of `a<b>`), and type arguments
    // that hold an operator or a bracket may be an expression in TypeScript too (`a<b+c>` is a comparison)
    expect(chain('a<b>\n'.repeat(29_125))).toBeGreaterThan(MAX_CHAIN);
    expect(ts('a<b+c>\n'.repeat(29_125))).toBeGreaterThan(MAX_CHAIN);
    expect(ts('a<(b)>\n'.repeat(29_125))).toBeGreaterThan(MAX_CHAIN);
    expect(ts('a<new b>\n'.repeat(29_125))).toBeGreaterThan(MAX_CHAIN); // a keyword: `new b` is no type, so no type arguments
    // oxc survives 512,000 lines of `a<b>` or `a<B[]>` as TS, and aborts at 29,125 of `a<b+c>` or `a<new b>` (r3/probes)
    expect(ts('a<b>\n'.repeat(29_125))).toBeLessThan(20);
    expect(ts('a<B[]>\n'.repeat(29_125))).toBeLessThan(20);
    expect(ts(`type A = {\n${'  n: Array<B[]>\n'.repeat(3_000)}}\n`)).toBeLessThan(40);
    // the `>` of a `=>` closes no type arguments: those a `,` keeps stay open
    expect(chain(`type T = ${'A<() => B, '.repeat(3_000)}C${'>'.repeat(3_000)};`)).toBeGreaterThan(30_000);
    expect(parseScript(members, 'ts').program).toBeDefined();
  });

  it('reads the brackets and elements as before: the stated shapes are refused at the bracket limit', () => {
    expect(scriptRefusal(`x = ${'('.repeat(MAX_NESTING + 1)}1${')'.repeat(MAX_NESTING + 1)};`, false)).toEqual({ what: 'brackets and elements', limit: MAX_NESTING });
    expect(scriptRefusal(`x = ${'<i>'.repeat(MAX_NESTING + 1)}${'</i>'.repeat(MAX_NESTING + 1)};`, true)).toEqual({ what: 'brackets and elements', limit: MAX_NESTING });
    expect(scriptRefusal(`x = ${'('.repeat(MAX_NESTING)}1${')'.repeat(MAX_NESTING)};`, false)).toBeNull();
    expect(() => parseScript(`x = ${'['.repeat(5_400)}1${']'.repeat(5_400)};`, 'tsx')).toThrow(/^brackets and elements nest more than 2,000 deep/);
    expect(() => parseScript(`x = ${'<i>'.repeat(18_100)}${'</i>'.repeat(18_100)};`, 'tsx')).toThrow(/^brackets and elements nest more than 2,000 deep/);
    expect(parseScript(`x = ${'('.repeat(MAX_NESTING)}1${')'.repeat(MAX_NESTING)};`, 'tsx').program).toBeDefined();
  });

  it('reads every script of this repository, and a file of statements without semicolons, well inside the limit', async () => {
    const { execFileSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const files = execFileSync('git', ['ls-files', 'src/**/*.ts', 'test/**/*.ts', 'test/**/*.mjs'], { encoding: 'utf8' }).trim().split('\n');
    const longest = Math.max(...files.map((f) => scriptShape(readFileSync(f, 'utf8'), false).chain));
    expect(longest).toBeLessThan(MAX_CHAIN / 4);
    expect(chain(`${'const a = b + c * d\nlet e = f ? g : h\nexport default { i: j }\n'.repeat(20_000)}`)).toBeLessThan(60);
  });

  // round 3, finding 1: a line that begins with export, import, default, case, return, throw or readonly begins a statement
  it('reads semicolon-free TypeScript as one statement per line: the shapes that were refused', () => {
    const shapes: [string, string][] = [
      ['export const', 'export const a = 1\n'.repeat(10_000)],
      ['export type', 'export type Maybe<T> = T | null\n'.repeat(3_000)],
      ['export arrow', 'export const f = () => g()\n'.repeat(3_000)],
      ['import', "import a from 'a'\n".repeat(10_000)],
      ['return and throw', `function f() {\n${'  if (a) return b\n  if (c) throw d\n  x = y\n'.repeat(5_000)}}\n`],
      ['cases', `switch (a) {\n${Array.from({ length: 5_000 }, (_, i) => `  case ${i}:\n    x = ${i}\n    break\n`).join('')}  default:\n    x = 0\n}\n`],
      ['readonly members', `class A {\n${'  readonly a = 1\n'.repeat(10_000)}}\n`],
    ];
    for (const [name, code] of shapes) {
      expect(scriptShape(code, false, true).chain, name).toBeLessThan(60);
      expect(scriptRefusal(code, false, true), name).toBeNull();
      expect(parseScript(code, 'ts').program, name).toBeDefined();
    }
    // a semicolon-free GraphQL codegen file (the shape graphql-codegen's typescript plugin writes, through prettier semi: false)
    const types = (i: number) => `export type User${i} = {\n  __typename?: 'User${i}'\n  id: Scalars['ID']\n  name?: Maybe<Scalars['String']>\n  posts: Array<Post>\n  friends?: Maybe<Array<Maybe<User${i}>>>\n}\n\nexport type Query${i}Args = {\n  first?: InputMaybe<Scalars['Int']>\n}\n\n`;
    const codegen = `export type Maybe<T> = T | null\nexport type InputMaybe<T> = Maybe<T>\n${Array.from({ length: 3_000 }, (_, i) => types(i)).join('')}`;
    expect(scriptShape(codegen, false, true).chain).toBeLessThan(60);
    expect(parseScript(codegen, 'ts').program).toBeDefined();
  });

  it("reads an Astro file's frontmatter and scripts too: the compiler aborts on a chain as oxc does", async () => {
    const { astroShape, astroAst } = await import('../../../../src/adapters/web/source/templates/astro.js');
    const { classifyProject } = await import('../../../../src/adapters/web/project.js');
    const root = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
    const project = { ...classifyProject({}, {}), root, dir: root };
    const front = (n: number) => `---\nx = ${'a='.repeat(n)}1;\n---\n<p class="a">x</p>\n`;
    const script = (n: number) => `<p>x</p>\n<script>\nx = ${'()=>'.repeat(n)}1;\n</script>\n`;
    expect(astroShape(front(30_000)).chain).toBeGreaterThan(MAX_CHAIN);
    expect(astroShape(script(30_000)).chain).toBeGreaterThan(MAX_CHAIN);
    expect(astroShape(front(5_500)).chain).toBeLessThanOrEqual(MAX_CHAIN);
    expect(astroShape(script(4_500)).chain).toBeLessThanOrEqual(MAX_CHAIN);
    for (const text of [front(30_000), script(30_000)]) {
      await expect(astroAst(text, project)).rejects.toThrow(/^chained operators and keywords nest more than 28,000 deep, which @astrojs\/compiler-rs can't parse without crashing/);
    }
    await expect(astroAst(front(5_500), project)).resolves.toBeDefined();
  });

  it("reads an Astro file's markup expressions too (hardening round 2, row 12): one aborts the compiler as a script does", async () => {
    const { astroShape, astroAst } = await import('../../../../src/adapters/web/source/templates/astro.js');
    const { classifyProject } = await import('../../../../src/adapters/web/project.js');
    const root = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
    const project = { ...classifyProject({}, {}), root, dir: root };
    const shapes: [string, (n: number) => string][] = [
      ['an expression child', (n) => `<p>{x = ${'a='.repeat(n)}1}</p>\n`],
      ['an attribute expression', (n) => `<p class={x = ${'a='.repeat(n)}1}>x</p>\n`],
      ['a conditional', (n) => `<p>{x = ${'a?b:'.repeat(n)}c}</p>\n`],
      ['a template hole in an attribute', (n) => `<p class={\`a \${x = ${'a='.repeat(n)}1}\`}>x</p>\n`],
      ['an expression inside an element inside an expression', (n) => `<p>{f(<b>{x = ${'()=>'.repeat(n)}1}</b>)}</p>\n`],
      ['an expression with no closing brace', (n) => `<p>{x = ${'a='.repeat(n)}1`],
    ];
    for (const [name, make] of shapes) {
      expect(astroShape(make(30_000)).chain, name).toBeGreaterThan(MAX_CHAIN);
      await expect(astroAst(make(30_000), project), name).rejects.toThrow(/^chained operators and keywords nest more than 28,000 deep, which @astrojs\/compiler-rs can't parse without crashing/);
    }
    // just under the guard, and the markup's own operator characters are no chain
    expect(astroShape(shapes[0]![1](5_500)).chain).toBeLessThanOrEqual(MAX_CHAIN);
    await expect(astroAst(shapes[0]![1](5_500), project)).resolves.toBeDefined();
    expect(astroShape(`<p>${'a = b ? c : d + e '.repeat(20_000)}</p>${'<i class="x-y">a=b</i>'.repeat(20_000)}`).chain).toBe(0);
    expect(astroShape(`${'<p>{a = 1}</p>'.repeat(20_000)}`).chain).toBe(5); // each expression is read alone
    // an element's text inside an expression is no code: its operators are no chain
    expect(astroShape(`<p>{ok && <i>${'a = b ? c : d '.repeat(20_000)}</i>}</p>`).chain).toBe(2); // the `&&`
    // nested expressions are read once, with the outermost: 1,900 levels around 400 KB are not 1,900 reads of it
    const nested = `${'<b>{'.repeat(1_900)}${'x '.repeat(200_000)}${'}</b>'.repeat(1_900)}`;
    const started = threadCpuMs(); // this thread's CPU, not every thread's (round 3, finding 5)
    expect(astroShape(nested).chain).toBeLessThan(10);
    const used = threadCpuMs() - started;
    expect(used).toBeLessThan(1000);
  });
});
