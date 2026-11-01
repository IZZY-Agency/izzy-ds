// Plan 4 Task 22: every class token the template scanner meets, where it is written (line, column, symbol) and with
// its group (the classes one element gets together). Every source text here is a test input.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { parseTemplate, scanOf } from '../../../src/adapters/web/source/templates/index.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// the kit's own install serves the framework parsers (vue, svelte), as in templates.test.ts
const project = (over: Partial<WebProject> = {}): WebProject => ({ ...classifyProject({}, {}), root: repoRoot, dir: repoRoot, ...over });
const sitesOf = async (file: string, text: string, p: WebProject = project()) => scanOf(await parseTemplate(file, text, p)).classSites;
const tokens = async (file: string, text: string, p?: WebProject) => (await sitesOf(file, text, p)).map((s) => s.token);

describe('class sites', () => {
  it('records each token with its line, 1-based column and symbol', async () => {
    const text = ['export function Card() {', '  return <p className="p-px  rounded-full" />;', '}', ''].join('\n');
    expect(await sitesOf('src/Card.tsx', text)).toEqual([
      { file: 'src/Card.tsx', line: 2, column: 24, symbol: 'Card', token: 'p-px', group: expect.any(String) },
      { file: 'src/Card.tsx', line: 2, column: 30, symbol: 'Card', token: 'rounded-full', group: expect.any(String) },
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
      { file: 'src/page.html', line: 1, column: 11, symbol: 'p', token: 'a', group: expect.any(String) },
      { file: 'src/page.html', line: 1, column: 14, symbol: 'p', token: 'md:b', group: expect.any(String) },
    ]);
  });
});
