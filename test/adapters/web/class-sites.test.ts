// Plan 4 Task 22: every class token the template scanner meets, where it is written (line, column, symbol) and with
// its group (the classes one element gets together). Every source text here is a test input.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { checkSites, parseTemplate, scanOf } from '../../../src/adapters/web/source/templates/index.js';
import { addClassExpr, inClassGroup, newScan, rootState, type RawClassSite } from '../../../src/adapters/web/source/templates/jsx.js';
import { leastOf, logCost } from '../../helpers/cpu.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// the kit's own install serves the framework parsers (vue, svelte), as in templates.test.ts
const project = (over: Partial<WebProject> = {}): WebProject => ({ ...classifyProject({}, {}), root: repoRoot, dir: repoRoot, ...over });
const sitesOf = async (file: string, text: string, p: WebProject = project()) => scanOf(await parseTemplate(file, text, p)).classSites;
const tokens = async (file: string, text: string, p?: WebProject) => (await sitesOf(file, text, p)).map((s) => s.token);

describe('class sites', () => {
  it('records each token with its line, 1-based column and symbol', async () => {
    const text = ['export function Card() {', '  return <p className="p-px  rounded-full" />;', '}', ''].join('\n');
    expect(await sitesOf('src/Card.tsx', text)).toEqual([
      { file: 'src/Card.tsx', line: 2, column: 24, symbol: 'Card', token: 'p-px', group: expect.any(String), motion: { list: expect.any(String), part: 0 } },
      { file: 'src/Card.tsx', line: 2, column: 30, symbol: 'Card', token: 'rounded-full', group: expect.any(String), motion: { list: expect.any(String), part: 0 } },
    ]);
  });

  it('groups the classes of one attribute, a helper call inside it included; a helper call elsewhere is its own group', async () => {
    const text = [
      "const extra = cn('ring');",
      "export const A = ({ on }) => <p className={cn('transition', on && 'ease-standard')} />;",
      'export const B = () => <p className="duration-150" />;',
      '',
    ].join('\n');
    const sites = await sitesOf('src/A.tsx', text);
    const group = (t: string) => sites.find((s) => s.token === t)!.group;
    expect(group('transition')).toBe(group('ease-standard'));
    expect(group('duration-150')).not.toBe(group('transition'));
    expect(group('ring')).not.toBe(group('transition'));
    expect(sites.filter((s) => s.token === 'transition')).toHaveLength(1); // read once, though the walk meets the call twice
  });

  it("reads the common helpers' string arguments: nested conditionals, arrays and object keys", async () => {
    const text = [
      "import classnames from 'classnames';",
      "import { twJoin } from 'tailwind-merge';",
      "const a = clsx('c1', on ? 'c2' : ['c3', { c4: on }]);",
      "const b = cn({ 'c5': on, c6: on }, off && 'c7');",
      "const c = classNames('c8');",
      "const d = classnames(['c9']);",
      "const e = twMerge('c10', `c11 ${x}`);",
      "const f = twJoin(on && 'c12');",
      "const g = cva('c13', { variants: { size: { sm: 'c14', lg: ['c15'] } }, compoundVariants: [{ size: 'sm', class: 'c16' }] });",
      "const h = tv({ base: 'c17', slots: { icon: 'c18' }, variants: { tone: { raised: { icon: 'c19' } } } });",
      "const i = unknownHelper('n1');",
      '',
    ].join('\n');
    const found = await tokens('src/h.ts', text);
    for (let n = 1; n <= 19; n++) expect(found, `c${n}`).toContain(`c${n}`);
    // cva/tv keys (variant, slot and option names) aren't classes; cva's compound selector values are read as strings
    for (const key of ['variants', 'size', 'lg', 'base', 'slots', 'icon', 'tone', 'raised', 'n1']) expect(found, key).not.toContain(key);
  });

  it("reads the project's own helpers (platforms.web.options.classHelpers) like clsx", async () => {
    const text = "const a = sx('c1', on && { c2: on });\n";
    expect(await tokens('src/h.ts', text)).toEqual([]);
    expect(await tokens('src/h.ts', text, project({ classHelpers: ['sx'] }))).toEqual(['c1', 'c2']);
  });

  it("groups a Vue element's class and :class, and gives each element its own group", async () => {
    const text = [
      '<template>',
      '  <div class="transition" :class="{ \'ease-standard\': on }"><span class="ring"></span></div>',
      '</template>',
      '',
    ].join('\n');
    const sites = await sitesOf('src/P.vue', text);
    const group = (t: string) => sites.find((s) => s.token === t)!.group;
    expect(group('transition')).toBe(group('ease-standard'));
    expect(group('ring')).not.toBe(group('transition'));
    expect(sites.find((s) => s.token === 'transition')).toMatchObject({ line: 2, column: 15 });
  });

  it("groups a Svelte element's class attribute and class: directives", async () => {
    const text = '<p class="transition" class:ease-standard={on}></p>\n<p class="ring"></p>\n';
    const sites = await sitesOf('src/P.svelte', text);
    const group = (t: string) => sites.find((s) => s.token === t)!.group;
    expect(group('transition')).toBe(group('ease-standard'));
    expect(group('ring')).not.toBe(group('transition'));
  });

  it('records HTML class tokens with their column', async () => {
    expect(await sitesOf('src/page.html', '<p class="a  md:b">x</p>\n')).toEqual([
      { file: 'src/page.html', line: 1, column: 11, symbol: 'p', token: 'a', group: expect.any(String), motion: { list: expect.any(String), part: 0 } },
      { file: 'src/page.html', line: 1, column: 14, symbol: 'p', token: 'md:b', group: expect.any(String), motion: { list: expect.any(String), part: 0 } },
    ]);
  });

  // PR #16 round 4: the motion rules judge one element's static class list, and skip what a second place decides
  it("marks one element's class list for the motion rules, never a component's, a spread element's or a helper call's", async () => {
    const motionOf = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion === undefined ? null : s.motion.dynamic === true ? 'dynamic' : 'static']);
    const tsx = [
      "const extra = cn('ring');",
      'export const A = ({ c, p }) => (',
      '  <div>',
      "    <p className={cn('a', c && 'b')} />",
      '    <p className={`d ${c}`} />',
      "    <p className={cn('e', c)} />",
      "    <p className={cn('f', { g: c, ...p })} />",
      '    <Card className="h" />',
      '    <p {...p} className="i" />',
      "    <p className={c && 'j'} />",
      '  </div>',
      ');',
      '',
    ].join('\n');
    expect(await motionOf('src/A.tsx', tsx)).toEqual([
      ['ring', null], ['a', 'static'], ['b', 'static'], ['d', 'dynamic'], ['e', 'dynamic'], ['f', 'dynamic'], ['g', 'dynamic'], ['h', null], ['i', null], ['j', 'static'],
    ]);
    const vue = '<template>\n  <div>\n    <p class="a" :class="c" />\n    <Card class="b" />\n    <p v-bind="attrs" class="d" />\n    <p class="e" />\n  </div>\n</template>\n';
    expect(await motionOf('src/A.vue', vue)).toEqual([['a', 'dynamic'], ['b', null], ['d', null], ['e', 'static']]);
    const svelte = '<p class="a {c}"></p>\n<Card class="b" />\n<p {...p} class="d"></p>\n<p class="e" class:f={c}></p>\n';
    expect(await motionOf('src/A.svelte', svelte)).toEqual([['a', 'dynamic'], ['b', null], ['d', null], ['e', 'static'], ['f', 'static']]);
  });

  // PR #16 round 5, rows 3, 5, 17 and 25: one element's class attributes are one list
  it('gives all of one element\'s class attributes one list, and marks a shorthand, a joined string or a repeat dynamic', async () => {
    const listsOf = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion?.list ?? null, s.motion?.dynamic === true]);
    const jsx = await listsOf('src/A.tsx', 'export const A = (p) => (\n  <div>\n    <i class="a" className="b" classList={{ c: p.c }} />\n    <i className={"d " + "e"} />\n  </div>\n);\n');
    expect(new Set(jsx.slice(0, 3).map((s) => s[1])).size).toBe(1);
    expect(jsx.slice(0, 3).map((s) => s[2])).toEqual([false, false, false]);
    // PR #16 round 9, row 4 (round 6, row 6, gave `e` no site): `d ` ends in a space, so `e` is a whole class; the join
    // leaves the list dynamic
    expect(jsx.slice(3).map((s) => [s[0], s[2]])).toEqual([['d', true], ['e', true]]);
    const vue = await listsOf('src/A.vue', '<template>\n  <div>\n    <i class="a" :class />\n  </div>\n</template>\n');
    expect(vue).toEqual([['a', expect.any(String), true]]);
    // PR #16 round 6, row 5: the browser keeps the first; a repeat is a group of its own, never the element's list
    const html = await listsOf('src/a.html', '<p class="a" class="b">x</p>\n');
    expect(html).toEqual([['a', expect.any(String), true], ['b', null, false]]);
  });

  // PR #16 round 6, row 6: a token that touches a run-time part is no class
  it('records no class site for a token that touches an expression, and marks the list dynamic', async () => {
    const svelte = await sitesOf('src/A.svelte', '<i class="transition-all duration-{0}"></i>\n<i class="transition-all {x}"></i>\n');
    expect(svelte.map((s) => [s.token, s.motion?.dynamic === true])).toEqual([['transition-all', true], ['transition-all', true]]);
    const tsx = await sitesOf('src/A.tsx', 'export const A = ({ x }) => <i className={`transition-all duration-${x}`} />;\n');
    expect(tsx.map((s) => [s.token, s.motion?.dynamic === true])).toEqual([['transition-all', true]]);
  });
});

// PR #16 round 7 (Codex row 4; the confirm's 2; the confirm's mutants R13 and R14). Every source text is a test input.
describe('class sites, round 7', () => {
  const lists = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion === undefined ? null : s.motion.dynamic === true]);

  it('row 9: a whole-attribute Svelte expression is read as JSX reads className={…}', async () => {
    for (const value of ['{cn("transition-all duration-300")}', '{"transition-all duration-300"}', '{["transition-all","duration-300"]}', '{`transition-all duration-300`}']) {
      expect(await lists('src/A.svelte', `<i class=${value}></i>\n`), value).toEqual([['transition-all', false], ['duration-300', false]]);
    }
    // a name, another call or a template hole may be any class
    expect(await lists('src/A.svelte', '<i class={x}></i>\n')).toEqual([]);
    expect(await lists('src/A.svelte', '<i class={cn("transition-all", x)}></i>\n')).toEqual([['transition-all', true]]);
    // an expression mixed into a quoted value makes it dynamic; one alone is stringified, so a list there is dynamic
    expect(await lists('src/A.svelte', '<i class="a {b}"></i>\n')).toEqual([['a', true]]);
    expect(await lists('src/A.svelte', '<i class="{"transition-all"}"></i>\n')).toEqual([['transition-all', false]]);
    expect(await lists('src/A.svelte', '<i class="{["transition-all"]}"></i>\n')).toEqual([]);
  });

  it('row 4: a class attribute written without a value is present: the first of a repeated pair', async () => {
    expect(await lists('src/a.html', '<p class class="transition-all"></p>\n')).toEqual([['transition-all', null]]);
    expect(await lists('src/A.vue', '<template><p class class="transition-all"></p></template>\n')).toEqual([['transition-all', null]]);
    expect(await lists('src/A.astro', '<p class class="transition-all"></p>\n')).toEqual([['transition-all', null]]);
  });

  it("the confirm's R13 and R14: a repeated JSX attribute is a group of its own; a token after a Svelte expression is no class", async () => {
    const jsx = await sitesOf('src/A.tsx', 'export const A = () => <i className="consumer" className="filler" />;\n');
    expect(new Set(jsx.map((s) => s.group)).size).toBe(2);
    expect(await lists('src/A.svelte', '<i class="{x}duration-0 transition-all"></i>\n')).toEqual([['transition-all', true]]);
  });
});

// PR #16 round 8 (Codex row 5). Every node and text is a test input.
describe('class sites, round 8', () => {
  it('row 5: the class reader follows a literal array at any depth, with a stack of its own', () => {
    // 10,000 nested arrays around one literal: no parser hands izzy-ds this (oxc's nesting guard refuses it), so the
    // reader is given the tree itself
    let node: unknown = { type: 'Literal', value: 'p-[13px]', start: 0, end: 10 };
    for (let i = 1; i <= 10_000; i++) node = { type: 'ArrayExpression', elements: [node, { type: 'Literal', value: `c${i}`, start: i * 2, end: i * 2 + 1 }], start: 0, end: 10 };
    const sites: RawClassSite[] = [];
    const scan = newScan('A.tsx', ' '.repeat(30_000), { consts: new Map(), objects: new Map() }, '', undefined, { sites });
    inClassGroup(scan, 0, () => addClassExpr(scan, node, 0, rootState()), true);
    expect(sites).toHaveLength(10_001);
    expect(sites[0]!.token).toBe('p-[13px]'); // the innermost first: source order
    expect(scan.groupFlags?.get(0)?.dynamic).toBeUndefined(); // literals all the way down: a static list
  });
});

// PR #16 round 9, row 4 (Codex): a join keeps its whole classes. Every source text is a test input.
describe('class sites, round 9', () => {
  const lists = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion === undefined ? null : s.motion.dynamic === true]);

  it('a token within one operand of a `+` join or a concat, bounded by whitespace or the joined string\'s edge, is a class site', async () => {
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"p-[13px]" + " bg-red-500"} />;\n')).toEqual([['p-[13px]', true], ['bg-red-500', true]]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a " + "b" + " c"} />;\n')).toEqual([['a', true], ['b', true], ['c', true]]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a ".concat("b", " c")} />;\n')).toEqual([['a', true], ['b', true], ['c', true]]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a ".concat("b").concat(" c")} />;\n')).toEqual([['a', true], ['b', true], ['c', true]]);
    // an empty operand joins its neighbours; a template literal's outer text is read as a string's
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a" + "" + " b"} />;\n')).toEqual([['a', true], ['b', true]]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a " + "" + "b"} />;\n')).toEqual([['a', true], ['b', true]]);
    expect(await lists('src/A.tsx', 'export const A = ({ x }) => <p className={`a ${x} b ` + "c"} />;\n')).toEqual([['a', true], ['b', true], ['c', true]]);
  });

  it('a token that runs across a join with no whitespace, or meets an operand the scan cannot read, is a fragment with no site', async () => {
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"p-[13px]" + "x"} />;\n')).toEqual([]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"transition-all " + "duration-" + "0"} />;\n')).toEqual([['transition-all', true]]);
    expect(await lists('src/A.tsx', 'export const A = ({ x }) => <p className={"a " + "b" + x + " c"} />;\n')).toEqual([['a', true], ['c', true]]);
    expect(await lists('src/A.tsx', 'export const A = ({ x }) => <p className={`a ${x}` + "b c"} />;\n')).toEqual([['a', true], ['c', true]]);
    expect(await lists('src/A.tsx', 'export const A = ({ c }) => <p className={"p-" + (c ? "1" : "2") + " m-1"} />;\n')).toEqual([['m-1', true]]);
    // a join inside a conditional operand keeps the outer join's edges
    expect(await lists('src/A.tsx', 'export const A = ({ c }) => <p className={"p-" + (c ? "1 a" + " b" : "2")} />;\n')).toEqual([['a', true], ['b', true]]);
  });

  it('a whole join is dynamic for the motion rules, so its element\'s transitions are skipped', async () => {
    // rendered web/transition-all: the join is built at run time
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"transition-all" + " duration-300"} />;\n')).toEqual([['transition-all', true], ['duration-300', true]]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"transition-all".concat(" duration-300")} />;\n')).toEqual([['transition-all', true], ['duration-300', true]]);
  });
});

// PR #16 round 10, rows 1 and 3 (Codex): a join is read once, from its outermost node, and only where a class expression
// is read. Every source text is a test input.
describe('class sites, round 10', () => {
  const lists = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion === undefined ? null : s.motion.dynamic === true]);

  it('a string .concat outside a class expression gives no site, as on origin/main', async () => {
    expect(await lists('src/A.tsx', 'export const caption = "Use p-[13px]".concat(" for spacing");\n')).toEqual([]);
    expect(await lists('src/A.tsx', 'const a = "b".concat(" c").concat(" d");\nexport const A = () => <p className="e" />;\n')).toEqual([['e', false]]);
  });

  it("a chain of concat calls is one join: its inner calls keep the outer join's edges", async () => {
    // `p-[13px]` + "" + "x" is `p-[13px]x`
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"p-[13px]".concat("").concat("x")} />;\n')).toEqual([]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"p-[13px] ".concat("x")} />;\n')).toEqual([['p-[13px]', true], ['x', true]]);
    // a mixed chain of + and concat, read once
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"a" + " b".concat(" c").concat("d") + " e"} />;\n')).toEqual([['a', true], ['b', true], ['e', true]]);
  });

  // the confirm review's X14: only a string's concat is a join; another value's may be an array's, read nowhere
  it("a concat on a value the scan can't read is no join: it gives no site", async () => {
    expect(await lists('src/A.tsx', 'export const A = ({ x }) => <p className={x.concat(" p-[13px]")} />;\n')).toEqual([]);
    expect(await lists('src/A.tsx', 'export const A = () => <p className={["a"].concat(" p-[13px]")} />;\n')).toEqual([]);
  });

  it("a class helper's argument is a class expression: its concat is a join there", async () => {
    expect(await lists('src/A.tsx', 'import { cn } from "./cn";\nexport const A = () => <p className={cn("a ".concat("b"))} />;\n')).toEqual([['a', true], ['b', true]]);
  });
});

// PR #16 round 11, row 4 (Codex xhigh on c41c338): an operand of a join the scan can't read as a string (an array, a
// spread, an object) is dynamic: no site, read no further, and it touches its neighbours. Test inputs throughout.
describe('class sites, round 11', () => {
  const lists = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => [s.token, s.motion === undefined ? null : s.motion.dynamic === true]);

  it('a concat operand that is no string gives no site: at run time it is joined as its string form', async () => {
    // `"x".concat(["p-[13px]"])` is `xp-[13px]` at run time (each gave a `p-[13px]` site)
    for (const expr of ['"x".concat(["p-[13px]"])', '"x".concat(...["p-[13px]"])', '"x".concat({ "p-[13px]": true })']) {
      expect(await lists('src/A.tsx', `export const A = () => <p className={${expr}} />;\n`), expr).toEqual([]);
    }
    // the string beside it keeps its own whole tokens
    expect(await lists('src/A.tsx', 'export const A = () => <p className={"x ".concat(["p-[13px]"])} />;\n')).toEqual([['x', true]]);
    expect(await lists('src/A.tsx', 'export const A = ({ x }) => <p className={"p-[13px] ".concat(x)} />;\n')).toEqual([['p-[13px]', true]]);
    // in a `+` join too: an array as one value of a conditional operand
    expect(await lists('src/A.tsx', 'export const A = ({ c }) => <p className={"p-[13px] " + (c ? ["m-[7px]"] : "q-[1px]")} />;\n')).toEqual([['p-[13px]', true], ['q-[1px]', true]]);
  });
});

// PR #16 round 11 follow-up (the coordinator's ruling on round 11's open item 2): a helper call in a join is a string whose edges are
// class edges. Bounded by whitespace or the joined string's edge on both sides, it keeps its sites; touching a neighbour,
// its result runs into it, so none of its sites count, its middle ones included. Test inputs throughout.
describe('class sites, round 11 follow-up', () => {
  const lists = async (file: string, text: string) => (await sitesOf(file, text)).map((s) => s.token);
  const tsx = (expr: string) => lists('src/A.tsx', `import { cn } from "./cn";\nexport const A = ({ c }) => <p className={${expr}} />;\n`);

  it('a helper call that touches a neighbour gives no site: its result runs into it', async () => {
    // `"x" + cn("p-[13px]")` is `xp-[13px]` at run time (it gave `p-[13px]`; origin/main gave `x` and `p-[13px]`)
    expect(await tsx('"x" + cn("p-[13px]")')).toEqual([]);
    expect(await tsx('cn("p-[13px] m-[7px]") + "y"')).toEqual([]);
    expect(await tsx('"x" + cn("q-[1px] m-[7px] p-[13px]")')).toEqual([]); // its middle one too
    expect(await tsx('"x".concat(cn("p-[13px]"))')).toEqual([]);
    expect(await tsx('"x" + (c ? cn("p-[13px]") : "")')).toEqual([]);
    // outside any class expression too: the walker reads a helper call where it stands
    expect(await lists('src/A.tsx', 'import { cn } from "./cn";\nconst s = "x" + cn("p-[13px]");\nexport const A = () => <p />;\n')).toEqual([]);
    for (const expr of ['"x" + (c ? cn("p-[13px]") : "")', '"x" + (c && cn("p-[13px]"))']) {
      expect(await lists('src/A.tsx', `import { cn } from "./cn";\nconst s = (c) => ${expr};\nexport const A = () => <p />;\n`), expr).toEqual([]);
    }
  });

  it('a helper call that whitespace or the string edge bounds on both sides keeps its sites', async () => {
    expect(await tsx('"x " + cn("p-[13px]")')).toEqual(['x', 'p-[13px]']);
    expect(await tsx('cn("p-[13px]") + " y"')).toEqual(['p-[13px]', 'y']);
    expect(await tsx('"x ".concat(cn("p-[13px]"), " y")')).toEqual(['x', 'p-[13px]', 'y']);
    expect(await lists('src/A.tsx', 'import { cn } from "./cn";\nconst s = "x " + cn("p-[13px]");\nexport const A = () => <p />;\n')).toEqual(['p-[13px]']);
    expect(await tsx('cn("p-[13px]")')).toEqual(['p-[13px]']);
  });

  it('a join of a long chain of helper calls is read once: linear', async () => {
    const chain = Array.from({ length: 4000 }, (_, i) => `cn("c${i % 64}")`).join(' + " " + ');
    // its cost in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
    const m = await leastOf(() => tsx(chain));
    logCost('class sites: a join of 4,000 helper calls', m);
    expect(m.value.length).toBe(4000);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 57.9 ms, this Mac's median 22; the bound is 2.5 times that,
    // rounded up (test/helpers/cpu.ts)
    expect(m.cpu).toBeLessThan(150);
  });
});

// PR #16 round 12, row 2 (Codex xhigh on c41c338..72275a5): a touching helper operand covers its whole subtree, so no
// helper inside it gives a site. Test inputs throughout.
describe('class sites, round 12', () => {
  const tsx = async (expr: string) => (await sitesOf('src/A.tsx', `import { cn } from "./cn";\nexport const A = () => <p className={${expr}} />;\n`)).map((s) => s.token);

  it('a helper nested in a touching helper operand gives no site; one in a bounded operand keeps its sites', async () => {
    expect(await tsx('"x" + cn(cn("p-[13px]"))')).toEqual([]); // it gave `p-[13px]`
    expect(await tsx('"x" + cn("a", cn("b", cn("p-[13px]")))')).toEqual([]);
    expect(await tsx('cn(cn("p-[13px]")) + "y"')).toEqual([]);
    expect(await tsx('"x " + cn(cn("p-[13px]"))')).toEqual(['x', 'p-[13px]']);
    expect(await tsx('cn(cn("p-[13px]")) + " y"')).toEqual(['p-[13px]', 'y']);
  });

  // found testing row 2, under the same ruling: a template literal's hole is an operand of its join
  it("a helper call in a template literal's hole is a join operand: touching its text, it gives no site", async () => {
    expect(await tsx('`a${cn("p-[13px]")}`')).toEqual([]); // `ap-[13px]` at run time (it gave `p-[13px]`)
    expect(await tsx('`${cn("p-[13px]")}b`')).toEqual([]);
    expect(await tsx('`a${c ? cn("p-[13px]") : ""}`')).toEqual([]);
    expect(await tsx('`${cn("q-[1px]")}${cn("p-[13px]")}`')).toEqual([]); // two holes touch each other
    expect(await tsx('"x " + `a${cn("p-[13px]")}`')).toEqual(['x']);
    // a hole at the template's edge touches what the template touches: here the `x` before it
    expect(await tsx('"x" + `${cn("p-[13px]")} b`')).toEqual(['b']);
    expect(await tsx('"x " + `${cn("p-[13px]")} b`')).toEqual(['x', 'p-[13px]', 'b']);
    expect(await tsx('`a ${cn("p-[13px]")}`')).toEqual(['a', 'p-[13px]']);
    expect(await tsx('`a ${cn("p-[13px]")} b`')).toEqual(['a', 'p-[13px]', 'b']);
    expect(await tsx('`${cn("p-[13px]")}`')).toEqual(['p-[13px]']);
    expect((await sitesOf('src/A.tsx', 'import { cn } from "./cn";\nconst s = `a${cn("p-[13px]")}`;\n')).map((x) => x.token)).toEqual([]);
  });
});

// PR #16 round 13, row 3 (Codex xhigh on 72275a5..2f8c163): a helper call is marked only once the reader has read it,
// and the walker still reads what lies under it that the reader left unread. Test inputs throughout.
describe('class sites, round 13', () => {
  const scope = { index: new Map(), feeds: new Map(), prefix: 'izzy' };
  const read = async (expr: string) => {
    const scan = scanOf(await parseTemplate('src/A.tsx', `function cn(...x) { return x.join(" "); }\nexport const A = ({ c }) => <p className={${expr}} />;\n`, project()));
    return { sites: scan.classSites.map((x) => x.token), findings: checkSites(scan.sites, scope).map((f) => f.rule) };
  };

  it("row 3: a helper in a helper's template literal hole, bounded by whitespace, keeps its sites", async () => {
    // origin/main and 72275a5 both report it; 2f8c163 lost it: the outer helper's subtree was skipped whole
    expect(await read('cn(`a ${cn("p-[13px]")} b`)')).toEqual({ sites: ['a', 'p-[13px]', 'b'], findings: ['web/tailwind-arbitrary-value'] });
    expect((await read('cn(c && `a ${cn("p-[13px]")}`, "q")')).sites).toEqual(['a', 'p-[13px]', 'q']);
    expect((await read('cn([`x ${cn("m-[7px]")}`])')).sites).toEqual(['x', 'm-[7px]']);
  });

  it('row 3: one that touches the text beside it gives none, as round 12 rules', async () => {
    expect(await read('cn(`a${cn("p-[13px]")}`)')).toEqual({ sites: [], findings: [] });
    expect((await read('cn(`${cn("p-[13px]")}b`)')).sites).toEqual([]);
    // a touching helper operand still covers all it holds
    expect((await read('"x" + cn(cn("p-[13px]"))')).sites).toEqual([]);
  });
});

// PR #16 round 14, row 1 (the confirm review of 2f8c163): burying a touching helper drops only the strings its result is
// made of; what is its own place under it is still read. Test inputs throughout.
describe('class sites, round 14', () => {
  const sites = async (text: string) => (await sitesOf('src/A.tsx', text)).map((x) => x.token);

  it("row 1: a JSX element under a touching helper keeps its own class list", async () => {
    expect(await sites('const c = "x" + cn(items.map((i) => <b className="p-[13px]"/>));\n')).toEqual(['p-[13px]']); // it gave none
    expect(await sites('export const A = () => <p className={"x" + cn(items.map((i) => <b className="p-[13px]"/>))} />;\n')).toEqual(['p-[13px]']);
    // what the helper's own result is made of still gives none: its strings, its template literals, the helpers they hold
    expect(await sites('const c = "x" + cn("p-[13px]");\n')).toEqual([]);
    expect(await sites('const c = "x" + cn(`a ${cn("p-[13px]")}`, cn("m-[7px]"));\n')).toEqual([]);
    // a helper that is a non-helper call's argument is its own place, as on origin/main
    expect(await sites('const c = "x" + cn(fn(cn("p-[13px]")));\n')).toEqual(['p-[13px]']);
  });

  it("row 1: the confirm review's pruning repros give origin/main's sites (bar a ruled fragment touching a call)", async () => {
    const cases: [string, string[]][] = [
      ['export const A = () => <p className={cn(items.map((i) => cn("p-[13px]")))}/>', ['p-[13px]']],
      ['export const A = () => <p className={cn(render(() => <b className="p-[13px]"/>))}/>', ['p-[13px]']],
      ['export const A = () => <ul className={cn("a", list.map((i) => <li key={i} className="p-[13px]" style={{ width: "13px", transition: "all 1s" }}/>))}/>', ['a', 'p-[13px]']],
      ['export const A = () => <p className={cn("a", fn(cn("p-[13px]")))}/>', ['a', 'p-[13px]']],
      ['export const A = () => <p className={cn(cond ? x.join(" ") : cn("p-[13px]"))}/>', ['p-[13px]']],
      ['const c = cn("a", other(() => cn("m-[7px]")));', ['a', 'm-[7px]']],
      ['const c = cn({ [cn("m-[7px]")]: x });', ['m-[7px]']],
      ['const b = cva("base", { variants: { size: { sm: fn(() => cn("p-[13px]")) } } });', ['base', 'p-[13px]']],
      ['const c = cn(() => <div style={{ width: "13px" }}/>);', []],
      ['const c = "x" + cn(items.map((i) => <b className="p-[13px]"/>));', ['p-[13px]']],
      ['const c = tw`p-4 ${f(cn("p-[13px]"))}`;', ['p-4', 'p-[13px]']],
      ['export const A = () => <p className={clsx(useMemo(() => cn("p-[13px]"), []))}/>', ['p-[13px]']],
      ['export const A = () => <p className={cn("a", cond && <b className="p-[13px]"/>)}/>', ['a', 'p-[13px]']],
      ['export const A = () => <p className={cn("a", `${g(<b className="p-[13px]"/>)}`)}/>', ['a', 'p-[13px]']],
      // origin/main also gives `x`, which touches the call's result: a fragment (round 9, row 4)
      ['export const A = () => <p className={"x" + f(cn("p-[13px]"))}/>', ['p-[13px]']],
      ['const t = `a${f(cn("p-[13px]"))}`;', ['p-[13px]']],
    ];
    for (const [text, want] of cases) expect(await sites(text), text).toEqual(want);
  });
  // PR #16 round 14, row 8 (Codex xhigh on 2f8c163..980ada3): every helper form the reader reads goes through the one
  // touching and bounded logic (helperOf). Each runtime value was checked with the helpers `tw` = strings[0] and `cn` = join.
  it('row 8: a tagged helper and an optional call touching a neighbour give no site; bounded, they keep theirs', async () => {
    // `"x" + tw`p-[13px]`` is `xp-[13px]` at run time; each gave p-[13px]
    expect(await sites('export const A = () => <p className={"x" + tw`p-[13px]`} />;')).toEqual([]);
    expect(await sites('export const A = () => <p className={"x" + cn?.("p-[13px]")} />;')).toEqual([]);
    expect(await sites('const c = "x" + tw`p-[13px]`;')).toEqual([]);
    expect(await sites('const c = "x" + cn?.("p-[13px]");')).toEqual([]);
    expect(await sites('const c = `x${cn?.("p-[13px]")}`;')).toEqual([]);
    expect(await sites('const c = `x${tw`p-[13px]`}`;')).toEqual([]);
    expect(await sites('export const A = () => <p className={"x".concat(tw`p-[13px]`)} />;')).toEqual([]);
    // as a touching call's, a touching tagged helper's middle sites are part of its result too (round 11 follow-up)
    expect(await sites('export const A = () => <p className={"x" + tw`a ${cn("p-[13px]")}`} />;')).toEqual([]);
    // bounded by whitespace, each is read as a call is
    expect(await sites('export const A = () => <p className={"x " + tw`p-[13px]`} />;')).toEqual(['x', 'p-[13px]']);
    expect(await sites('export const A = () => <p className={"x " + cn?.("p-[13px]") + " y"} />;')).toEqual(['x', 'p-[13px]', 'y']);
    expect(await sites('const c = "x " + tw`p-[13px]` + " y";')).toEqual(['p-[13px]']);
    expect(await sites('export const A = () => <p className={cn?.("p-[13px]")} />;')).toEqual(['p-[13px]']);
    // and in the join's own class group, as a bounded call is: each was a group of its own, read by the walker
    for (const helper of ['cn("p-[13px]")', 'tw`p-[13px]`', 'cn?.("p-[13px]")']) {
      const groups = (await sitesOf('src/A.tsx', `export const A = () => <p className={"x " + ${helper}} />;`)).map((x) => x.group);
      expect(new Set(groups).size, helper).toBe(1);
    }
    // what is its own place under one is still read (row 1)
    expect(await sites('export const A = () => <p className={"x" + cn?.(items.map((i) => <b className="m-[7px]"/>))} />;')).toEqual(['m-[7px]']);
  });
});

// PR #16 round 15 (Codex xhigh on 980ada3..52b2690, its 2; the round-14 confirm, its F1; the round-14 verification, its
// M1c and its 60 join cases): every helper form is a helper in every mode of the class reader (helperOf), so a touching
// helper's silent reading reaches each one at any depth. Test inputs throughout.
describe('class sites, round 15', () => {
  const sites = async (text: string) => (await sitesOf('src/A.tsx', text)).map((x) => x.token);

  it('row 2: an optional or tagged helper buried in a touching helper gives no site, at any depth', async () => {
    // each is `xp-[13px]`-like at run time; the optional-call forms each gave `p-[13px]` at 52b2690
    for (const expr of [
      '"x" + cn(cn?.("p-[13px]"))',
      '"x" + cn(tw`p-[13px]`)',
      '"x" + cn?.(cn("p-[13px]"))',
      '"x" + cn([cn?.("p-[13px]")])',
      '"x" + cn("a", { [cn?.("p-[13px]")]: c })',
      '"x" + tw`a ${cn?.("p-[13px]")}`',
      '"x" + cn(cn?.(cn?.(tw`p-[13px]`)))',
      '"x" + cn(c ? cn?.("p-[13px]") : "")',
    ]) {
      expect(await sites(`const c = ${expr};\n`), expr).toEqual([]);
      expect(await sites(`export const A = () => <p className={${expr}} />;\n`), `className={${expr}}`).toEqual([]);
    }
    // bounded, the same helpers keep their sites
    expect(await sites('const c = "x " + cn(cn?.("p-[13px]"));\n')).toEqual(['p-[13px]']);
    expect(await sites('export const A = () => <p className={"x " + cn(cn?.("p-[13px]"))} />;\n')).toEqual(['x', 'p-[13px]']);
    expect(await sites('export const A = () => <p className={cn([cn?.("p-[13px]")])} />;\n')).toEqual(['p-[13px]']);
    // what is its own place under one is still read (round 14, row 1)
    expect(await sites('const c = "x" + cn(cn?.(items.map((i) => <b className="p-[13px]"/>)));\n')).toEqual(['p-[13px]']);
    expect(await sites('const c = "x" + cn(cn?.(fn(cn("p-[13px]"))));\n')).toEqual(['p-[13px]']);
  });

  it("row 2: an optional helper call is read in its class expression's group, as a call is", async () => {
    for (const helper of ['cn("p-[13px]")', 'cn?.("p-[13px]")']) {
      const groups = (await sitesOf('src/A.tsx', `export const A = () => <p className={cn("a", ${helper})} />;`)).map((x) => x.group);
      expect(new Set(groups).size, helper).toBe(1);
    }
  });

  it("row 5: a template literal joined in a touching helper's result has its holes read with it (the verifier's M1c)", async () => {
    // `"x" + cn("a " + ...)` is `xa p-[13px]` at run time: the helper's result touches `x`, so none of its sites count
    expect(await sites('const c = "x" + cn("a " + `${cn("p-[13px]")}`);\n')).toEqual([]);
    expect(await sites('const c = "x" + cn("a " + `b ${cn("p-[13px]")} c`);\n')).toEqual([]);
    // a JSX element in such a hole is its own place, still read
    expect(await sites('const c = "x" + cn("a " + `${g(<b className="p-[13px]"/>)}`);\n')).toEqual(['p-[13px]']);
  });

  it("row 9, pinned: a touching helper's own edge space doesn't bound it", async () => {
    // tailwind-merge's `cn` (`twMerge(clsx(…))`) splits its classes and joins them again, which drops the helper's own
    // edge whitespace: with tailwind-merge 3.7.0, `"x" + cn(" p-[13px]")` is `xp-[13px]` at run time (clsx alone would
    // keep the space). A helper's own edge space can't be trusted, so its sites never count.
    expect(await sites('const c = "x" + cn(" p-[13px]");\n')).toEqual([]);
    expect(await sites('const c = cn("p-[13px] ") + "y";\n')).toEqual([]);
    expect(await sites('export const A = () => <p className={"x" + cn(" p-[13px] ")} />;\n')).toEqual([]);
  });
});

// PR #16 round 15, row 13 (Codex medium on 52b2690..67a5bfa, a regression of row 2): a helper reached through an optional
// call is one condition for its classes, as `cn && cn(…)` is: when `cn` is absent, nothing applies. Test inputs throughout.
describe('class sites, round 15, row 13', () => {
  const flags = async (text: string) => (await sitesOf('src/A.tsx', text)).map((x) => [x.token, x.conditional === true, x.motion !== undefined]);

  it("row 13: an optional helper call's classes are conditional, with the same flags as `cn && cn(…)`", async () => {
    // Codex's repro: the class was unconditional at 67a5bfa
    const optional = await flags('export const A = ({ cn }) => <i className={clsx(cn?.("hover:scale-105"))} />;\n');
    expect(optional.map(([, conditional]) => conditional)).toEqual([true]);
    expect(optional).toEqual(await flags('export const A = ({ cn }) => <i className={clsx(cn && cn("hover:scale-105"))} />;\n'));
    // a plain call is unconditional, as before
    expect((await flags('export const A = ({ cn }) => <i className={clsx(cn("hover:scale-105"))} />;\n')).map(([, conditional]) => conditional)).toEqual([false]);
    // in every mode: as the class expression itself, as an argument, in an array, as a bounded join operand, read by the walker
    for (const text of [
      'export const A = () => <i className={cn?.("p-[13px]")} />;\n',
      'export const A = () => <i className={cn("a", [cn?.("p-[13px]")])} />;\n',
      'export const A = () => <i className={"a " + cn?.("p-[13px]")} />;\n',
      'const c = cn?.("p-[13px]");\n',
    ]) expect((await flags(text)).filter(([token]) => token === 'p-[13px]').map(([, conditional]) => conditional), text).toEqual([true]);
    // a nested plain call under an optional one is under its condition too
    expect((await flags('const c = cn?.("a", cn("p-[13px]"));\n')).map(([, conditional]) => conditional)).toEqual([true, true]);
  });

  it("row 13: row 2's touching cases are unchanged: none gives a site", async () => {
    for (const expr of ['"x" + cn(cn?.("p-[13px]"))', '"x" + cn?.(cn("p-[13px]"))', '"x" + cn([cn?.("p-[13px]")])', '"x" + tw`a ${cn?.("p-[13px]")}`']) {
      expect(await flags(`const c = ${expr};\n`), expr).toEqual([]);
    }
  });
});
