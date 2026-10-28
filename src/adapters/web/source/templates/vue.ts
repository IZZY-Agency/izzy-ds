// Vue single-file components (Plan 4 Task 5): `vue/compiler-sfc` parse, template AST walk.
import { importFromProject, ToolMissingError } from '../../tools.js';
import type { WebProject } from '../../project.js';
import { addClassExpr, addClassString, addStyleExpr, collectConsts, newScan, parseExpression, parseProgram, rootState, sitesOf, type Node, type ScriptLang, type Scan, type State } from './jsx.js';
import type { StyleSite } from './index.js';

interface SfcBlock { content: string; lang?: string }
interface Descriptor {
  template: { ast: Node | null } | null;
  script: SfcBlock | null;
  scriptSetup: SfcBlock | null;
  styles: SfcBlock[];
}
interface Sfc {
  parse(source: string, options?: { filename?: string }): { descriptor: Descriptor };
}
const loaded = new Map<string, Promise<Sfc>>();

export function loadVue(p: WebProject): Promise<Sfc> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = importFromProject<Sfc & { default?: Sfc }>(p.dir, 'vue/compiler-sfc')
      .then((m) => (typeof m.parse === 'function' ? m : (m.default as Sfc)))
      .catch((err: unknown) => {
        if (err instanceof ToolMissingError) throw new ToolMissingError('vue', `vue is not installed in the project; .vue files cannot be scanned (${err.message})`);
        throw err;
      });
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

const scriptLang = (lang: string | undefined): ScriptLang => (lang === 'ts' || lang === 'tsx' || lang === 'jsx' ? lang : 'js');

export async function vueDescriptor(file: string, text: string, p: WebProject): Promise<Descriptor> {
  return (await loadVue(p)).parse(text, { filename: file }).descriptor;
}

export function vueScripts(d: Descriptor): { code: string; lang: ScriptLang }[] {
  return [d.script, d.scriptSetup].flatMap((b) => (b ? [{ code: b.content, lang: scriptLang(b.lang) }] : []));
}

// Vue's own node types (@vue/compiler-core NodeTypes).
const ELEMENT = 1;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;

// Parses a directive expression and hands it over with the offset base of its first character.
function expression(source: string, start: number, use: (n: Node, base: number) => void): void {
  const n = parseExpression(source);
  if (n !== null) use(n, start - 1);
}

// A Vue template node: `type` is a @vue/compiler-core NodeTypes number.
type VueNode = Omit<Node, 'type'> & { type: number };

function walk(node: VueNode, scan: Scan, st: State): void {
  let next = st;
  if (node.type === ELEMENT) {
    if (node.tag !== 'template') next = { ...st, tags: [...st.tags, node.tag] };
    for (const prop of node.props ?? []) {
      if (prop.type === ATTRIBUTE && prop.name === 'class' && prop.value) {
        const quoted = /^["']/.test(prop.value.loc.source) ? 1 : 0;
        addClassString(scan, prop.value.content, prop.value.loc.start.offset + quoted, next);
      } else if (prop.type === DIRECTIVE && prop.name === 'bind' && prop.exp?.type === 4 && prop.arg?.isStatic) {
        const arg = prop.arg.content;
        if (arg === 'class') expression(prop.exp.content, prop.exp.loc.start.offset, (n, base) => addClassExpr(scan, n, base, next));
        else if (arg === 'style') expression(prop.exp.content, prop.exp.loc.start.offset, (n, base) => addStyleExpr(scan, n, base, next));
      }
    }
  }
  for (const child of node.children ?? []) if (typeof child === 'object' && child !== null) walk(child as VueNode, scan, next);
}

export async function extractVue(file: string, text: string, p: WebProject): Promise<StyleSite[]> {
  const d = await vueDescriptor(file, text, p);
  const consts = new Map<string, string | number>();
  for (const b of vueScripts(d)) for (const [k, v] of collectConsts(parseProgram(b.code, b.lang))) consts.set(k, v);
  const scan = newScan(file, text, consts, '');
  if (d.template?.ast) walk(d.template.ast as unknown as VueNode, scan, rootState());
  return sitesOf(scan);
}

export async function vueStyles(file: string, text: string, p: WebProject): Promise<string[]> {
  return (await vueDescriptor(file, text, p)).styles.map((s) => s.content);
}
