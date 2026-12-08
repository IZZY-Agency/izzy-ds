// Svelte components (Plan 4 Task 5): `svelte/compiler` parse in modern mode.
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import type { WebProject } from '../../project.js';
import { importFromProject, ToolMissingError } from '../../tools.js';
import { cssIdentName } from '../css-ident.js';
import { lineOf, lineStarts } from '../lines.js';
import { asciiLower } from '../css-tokens.js';
import { attributeOffsets, decodeAsHtml, type OffsetMap } from './entities.js';
import {
  addClassExpr, addClassString, addResolved, addStyleDeclarations, addStyleValue, collectBindings, collectClassFns, inClassGroup, inStyleApplication, isMotionStyle, isNode, isStyleProperty, markDynamic, patternNames, newScan, resolveParts,
  rootState, sanitised, sitesOf, tagPath, underCondition, unwrap, walkJs, walkTree, HOLE, type ClassSink, type Node, type Scan, type ScriptLang, type State,
} from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';

interface SvelteCompiler {
  parse(source: string, options: { modern: true; filename?: string }): Node;
}
const loaded = new Map<string, Promise<SvelteCompiler>>();

export function loadSvelte(p: WebProject): Promise<SvelteCompiler> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = importFromProject<SvelteCompiler>(p.dir, 'svelte/compiler', p.root).catch((err: unknown) => {
      if (err instanceof ToolMissingError) throw new ToolMissingError('svelte', `svelte is not installed in the project; .svelte files cannot be scanned (${err.message})`);
      throw err;
    });
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

/**
 * A component's AST, and how Svelte decodes one character reference in an attribute value (PR #16 round 8, row 6): its
 * own table, whose `&NotEqualTilde;` is one code point where HTML's is two, read from Svelte's own parse of the reference
 * alone; HTML's (decodeAsHtml) when that parse has no text to give.
 */
// ---- Svelte's own limits (hardening row 7) ----
// Probed on svelte 5.57.2's `parse` (child processes of 256 MB, `modern: true`):
// - nesting: its parser recurses over elements, blocks, `<style>` rules and a script's brackets, and throws a RangeError
//   ("Maximum call stack size exceeded", or acorn's "Not enough stack space to parse input") from about 250 to 500 levels
//   down (250 parse, 500 throw), by the stack left where it is called. Catchable, never a crash, but the reason says nothing:
//   svelteParse names the file and the limit;
// - attributes: `unique_names.includes(…)` over an element's attributes, quadratic: 4,000 take 89 ms, 8,000 464 ms, 16,000
//   1.1 s, 32,000 6.7 s (the same for 32,000 class directives). An element with more than MAX_ATTRIBUTES is refused before
//   Svelte reads it.

/** The most attributes and directives one element may have: about a third of a second of Svelte's parse. */
export const MAX_ATTRIBUTES = 10_000;

/** A component Svelte's parser can't read within its limits: an error unit naming the file, never a hang or a bare RangeError. */
export class SvelteLimitError extends Error {
  constructor(file: string, what: string) {
    super(`${file}: ${what}; izzy-ds can't check this file`);
    this.name = 'SvelteLimitError';
  }
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isLetter = (c: string | undefined) => c !== undefined && /[A-Za-z]/.test(c);

// Where the `{…}` opening at `from` ends: after its matching `}`, strings, template literals and comments inside skipped.
function bracesEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      if (end === -1) return text.length;
      i = end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) return text.length;
      i = end + 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return text.length;
}

/**
 * The offset of the first element in a component with more than MAX_ATTRIBUTES attributes and directives, read in one pass:
 * the text outside tags (its `{…}` skipped), comments and the raw text of `<script>` and `<style>` skipped, each tag's
 * attributes counted (a name, with its value; a `{…}` spread or shorthand). An attribute value's `{…}` holds its own `>` and
 * quotes. null when no element has that many.
 */
export function crowdedElement(text: string): number | null {
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (c === '{') {
      i = bracesEnd(text, i);
    } else if (c !== '<') {
      i++;
    } else if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
    } else if (!isLetter(text[i + 1])) {
      i++;
    } else {
      const start = i;
      let j = i + 1;
      while (j < n && /[\w:.-]/.test(text[j]!)) j++;
      const name = text.slice(i + 1, j); // as Svelte compares it: <STYLE> is a component, whose children are markup
      let count = 0;
      while (j < n && text[j] !== '>') {
        const d = text[j]!;
        if (isSpace(d) || d === '/') {
          j++;
        } else if (d === '{') {
          count++;
          j = bracesEnd(text, j);
        } else {
          count++;
          const from = j;
          while (j < n && !isSpace(text[j]) && !'=>/{'.includes(text[j]!)) j++;
          if (j === from) j++; // never stand still
          while (j < n && isSpace(text[j])) j++;
          if (text[j] === '=') {
            j++;
            while (j < n && isSpace(text[j])) j++;
            const q = text[j];
            if (q === '"' || q === "'") {
              for (j++; j < n && text[j] !== q; ) j = text[j] === '{' ? bracesEnd(text, j) : j + 1;
              j++;
            } else if (text[j] === '{') {
              j = bracesEnd(text, j);
            } else {
              while (j < n && !isSpace(text[j]) && text[j] !== '>') j++;
            }
          }
        }
        if (count > MAX_ATTRIBUTES) return start;
      }
      i = j + 1;
      if (name === 'script' || name === 'style') {
        // raw text to the close Svelte looks for (1-parse/state/element.js), found in the text itself: no case folding, which
        // changes the length of a string with an `İ` in it, and so every index after it (hardening round 3, finding 4)
        const close = text.indexOf(`</${name}>`, i);
        i = close === -1 ? n : close;
      }
    }
  }
  return null;
}

export async function svelteParse(file: string, text: string, p: WebProject): Promise<{ ast: Node; decode: (reference: string) => string }> {
  // before the compiler is loaded: a refused file never waits for it (hardening round 3, finding 5)
  const crowded = crowdedElement(text);
  if (crowded !== null) throw new SvelteLimitError(file, `the element at line ${lineOf(lineStarts(text), crowded)} has more than ${MAX_ATTRIBUTES.toLocaleString('en-US')} attributes, on which Svelte's parser takes quadratic time`);
  const compiler = await loadSvelte(p);
  const decode = (reference: string): string => {
    try {
      const value = compiler.parse(`<i a="${reference}"></i>`, { modern: true }).fragment?.nodes?.[0]?.attributes?.[0]?.value;
      const parts = partsOf(value);
      if (parts !== null && parts.every((x) => x.type === 'Text')) return parts.map((x) => x.data ?? '').join('');
    } catch {
      // not one Svelte reads alone
    }
    return decodeAsHtml(reference);
  };
  try {
    return { ast: compiler.parse(text, { modern: true, filename: file }), decode };
  } catch (err) {
    // Svelte's parser recurses: past a few hundred levels of nesting it runs out of stack (see the probe above)
    if (err instanceof RangeError || (err instanceof Error && /Not enough stack space/.test(err.message))) {
      throw new SvelteLimitError(file, "nested too deeply for Svelte's parser, which runs out of stack past a few hundred levels of elements, blocks, style rules or brackets");
    }
    throw err;
  }
}

const ELEMENTS = new Set([
  'RegularElement', 'Component', 'SvelteElement', 'SvelteComponent', 'SvelteSelf', 'SvelteFragment', 'SvelteBoundary', 'SlotElement',
  'TitleElement', 'SvelteHead', 'SvelteBody', 'SvelteWindow', 'SvelteDocument',
]);

type Part = { type: string; start: number; end: number; data?: string; expression?: Node };
const partsOf = (value: unknown): Part[] | null => (Array.isArray(value) ? (value as Part[]) : isNode(value) ? [value as Part] : null);

// A class attribute. A whole-attribute expression (`class={cn('a', b && 'c')}`) is read as JSX's `className={…}` is
// (PR #16 round 7, row 9): literals, literal arrays and class-helper calls are static, anything else dynamic. A quoted
// value is its text parts' classes and its expressions': an expression mixed into it makes the list dynamic, and a token
// that touches one with no space between them is no class (round 6, row 6: `duration-{0}`). A quoted value that is one
// expression alone is that expression's text (Svelte stringifies it, never clsx), so a list or object there is dynamic.
function classAttribute(node: Node, scan: Scan, st: State): void {
  if (isNode(node.value) && node.value.type === 'ExpressionTag') {
    addClassExpr(scan, node.value.expression, 0, st);
    return;
  }
  const parts = partsOf(node.value) ?? [];
  if (parts.length === 1 && parts[0]!.type === 'ExpressionTag' && isNode(parts[0]!.expression)) {
    const expression = unwrap(parts[0]!.expression);
    if (expression.type === 'ArrayExpression' || expression.type === 'ObjectExpression') markDynamic(scan);
    else addClassExpr(scan, expression, 0, st);
    return;
  }
  parts.forEach((part, i) => {
    if (part.type === 'Text') addClassString(scan, part.data ?? '', part.start, st, { start: parts[i - 1]?.type === 'ExpressionTag', end: parts[i + 1]?.type === 'ExpressionTag' });
    else if (part.type === 'ExpressionTag') {
      markDynamic(scan);
      addClassExpr(scan, part.expression, 0, st);
    }
  });
}

// A style directive (`style:padding={…}`, `style:--gap="…"`) or a component's custom-property prop (`<Comp --gap="…">`).
function styleDirective(node: Node, scan: Scan, st: State): void {
  const property = String(node.name);
  // `style:all` resets the element's transitions, for the motion rules only (PR #16 round 6, row 3)
  const only = !isStyleProperty(property);
  if (only && !isMotionStyle(property)) return;
  const snippet = scan.text.slice(node.start, node.end);
  const parts = partsOf(node.value);
  // `style:x|important` keeps its priority on every branch (PR #16 round 3, row 9)
  const more = { ...(Array.isArray(node.modifiers) && node.modifiers.includes('important') ? { important: true } : {}), ...(only ? { motionOnly: true } : {}) };
  if (parts === null) {
    // `style:color` shorthand reads a variable of that name
    addResolved(scan, property, [{ text: property, dynamic: true }], st, snippet, node.start, 0, more);
  } else if (parts.length === 1 && parts[0]!.type === 'ExpressionTag') {
    addStyleValue(scan, property, parts[0]!.expression, 0, st, snippet, node.start, more);
  } else {
    const display = parts.length === 0 ? '' : scan.text.slice(parts[0]!.start, parts[parts.length - 1]!.end);
    const resolved = resolveParts(parts.map((x) => (x.type === 'Text' ? { text: x.data ?? '' } : { expr: x.expression! })), scan, 0, display);
    addResolved(scan, property, resolved, st, snippet, node.start, 0, more);
  }
}

// A Svelte element's `style="…"` attribute: it reaches the element before its style directives, which override it, so
// it joins the element's style application as its static style (PR #16 rounds 3 and 4); stylelint judges its values.
// In a mixed one (`transition: width 200ms; color: {c}`), each expression in a value stands for a run-time part; one
// anywhere else may be any declaration, so the element's motion is the rendered stage's (mixedStyle).
function staticStyle(node: Node, scan: Scan, st: State): void {
  const parts = partsOf(node.value);
  if (parts === null || parts.length === 0) return;
  // each text part's offset map, from the decoding (PR #16 round 7, rows 3 and 8): a place no map gives can't be trusted
  const maps = new Map<Part, OffsetMap>();
  for (const part of parts) {
    if (part.type !== 'Text') continue;
    const map = attributeOffsets(scan.text.slice(part.start, part.end), part.data ?? '', part.start, scan.decode);
    if (map === null) {
      if (scan.app !== undefined) scan.app.unknown = true;
      return;
    }
    maps.set(part, map);
  }
  if (parts.length === 1 && parts[0]!.type === 'Text') {
    const map = maps.get(parts[0]!)!;
    addStyleDeclarations(scan, parts[0]!.data ?? '', parts[0]!.start, st, { motionOnly: true, static: true }, (offset) => map.start(offset));
    return;
  }
  mixedStyle(parts, maps, scan, st);
}


/**
 * The static part of a mixed `style` attribute (PR #16 rounds 5 and 6, rows 1, 2, 4, 8 and 24), from Svelte's own parts:
 * each text part's decoded `data`, and a one-character filler for each expression, whose place in the built text is
 * kept. Read with PostCSS, so a comment or a commented `!important` reads as the browser reads it. A declaration whose
 * name a filler reaches may be any declaration, so the element's motion is the rendered stage's; a value token a filler
 * reaches is a run-time part (a var(): non-zero in the duration slot, the convention). Nothing searches the file, and
 * the built text is the decoded text plus one character per expression. A snippet is the source as written, placed by
 * each text part's offset map (`maps`, round 7, rows 3 and 8); pieces and fillers are found by binary search.
 */
function mixedStyle(parts: Part[], maps: ReadonlyMap<Part, OffsetMap>, scan: Scan, st: State): void {
  let css = '';
  const pieces: { at: number; part: Part }[] = [];
  const fillers: [number, number][] = [];
  for (const part of parts) {
    pieces.push({ at: css.length, part });
    if (part.type === 'Text') css += part.data ?? '';
    else {
      fillers.push([css.length, css.length + 1]);
      css += 'x';
    }
  }
  // whether a filler reaches [from, to): the first one that ends after `from` starts before `to`
  const filled = (from: number, to: number) => {
    let lo = 0;
    let hi = fillers.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (fillers[mid]![1] <= from) lo = mid + 1;
      else hi = mid;
    }
    return lo < fillers.length && fillers[lo]![0] < to;
  };
  // the file offset of the character at a built offset: in a text part, where its map puts it (with `after`, where it
  // ends); in a filler, the expression's start, or with `after`, its end
  const fileAt = (offset: number, after = false): number => {
    let lo = 0;
    let hi = pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pieces[mid]!.at <= offset) lo = mid;
      else hi = mid - 1;
    }
    const { at, part } = pieces[lo]!;
    if (part.type !== 'Text') return after ? part.end : part.start;
    const map = maps.get(part)!;
    return after ? map.end(offset - at) : map.start(offset - at);
  };
  let root: postcss.Root;
  try {
    root = postcss.parse(css, { map: false });
  } catch {
    if (scan.app !== undefined) scan.app.unknown = true; // not CSS postcss reads
    return;
  }
  for (const n of root.nodes) {
    if (n.type === 'comment') continue;
    const from = n.source?.start?.offset ?? 0;
    if (n.type !== 'decl' || filled(from, from + n.prop.length)) {
      if (scan.app !== undefined) scan.app.unknown = true;
      continue;
    }
    const property = asciiLower(n.prop.trim());
    if (!isStyleProperty(property) && !isMotionStyle(property)) continue;
    const valueStart = from + n.prop.length + (n.raws.between ?? ':').length;
    const raw = (n.raws as { value?: { raw?: string } }).value?.raw ?? n.value;
    let value = n.value;
    let hole: string | undefined;
    if (filled(valueStart, valueStart + raw.length)) {
      // each top-level token a filler reaches is one filler (HOLE: PR #16 round 8, row 4), a run-time part, which a
      // message shows as `…`; every other token is the text as written, sanitised
      value = valueParser(raw).nodes.map((t) => (filled(valueStart + t.sourceIndex, valueStart + t.sourceEndIndex) ? HOLE : sanitised(raw.slice(t.sourceIndex, t.sourceEndIndex)))).join('');
      hole = HOLE;
    }
    // a declaration's span holds its own `;`, which its snippet leaves out; a `;` a character reference gives (the
    // `&#115;` of `1&#115;`) is the reference's, and stays
    let to = n.source?.end?.offset ?? css.length;
    if (css[to - 1] === ';' && css[to - 2] !== '\\') to--;
    const snippet = scan.text.slice(fileAt(from), fileAt(Math.max(from, to - 1), true)).trim();
    const resolved = hole === undefined ? { text: value, dynamic: false } : { text: value, dynamic: false, hole };
    addResolved(scan, property, [resolved], st, snippet, fileAt(from), 0, { motionOnly: true, static: true, ...(n.important ? { important: true } : {}) });
  }
}

// A plain element or `<svelte:element>`, with no spread attribute (which may replace its class and style): its class
// and style attributes are its own (PR #16 round 4). A component decides where they go and what joins them.
const OWN_ELEMENTS = new Set(['RegularElement', 'SvelteElement']);
const ownAttributes = (node: Node) => OWN_ELEMENTS.has(node.type) && !(node.attributes ?? []).some((a: Node) => a.type === 'SpreadAttribute');

// Every element of a fragment, in source order (walkTree: no recursion over the depth, PR #16 round 7, row 15).
function walk(root: unknown, scan: Scan, state: State): void {
  walkTree(root, state, (node, st) => (ELEMENTS.has(node.type) ? element(node, scan, st) : st), 'attributes');
}
function element(node: Node, scan: Scan, st: State): State {
  const inner: State = { ...st, path: tagPath(st.path, String(node.name)), element: ownAttributes(node) };
  // an element's class attribute and class: directives are one group: the classes it applies together; its style
  // attribute and style directives are one style application: they reach the element together (PR #16 round 2)
  inClassGroup(scan, node.start, () => inStyleApplication(scan, () => {
    for (const attr of node.attributes ?? []) if (attr.type === 'Attribute' && attr.name === 'style') staticStyle(attr, scan, inner);
    for (const attr of node.attributes ?? []) {
      if (attr.type === 'Attribute' && attr.name === 'class') classAttribute(attr, scan, inner);
      else if (attr.type === 'StyleDirective') styleDirective(attr, scan, inner);
      else if (attr.type === 'Attribute' && cssIdentName(String(attr.name)).startsWith('--')) styleDirective(attr, scan, inner);
      else if (attr.type === 'ClassDirective') underCondition(scan, () => addClassString(scan, String(attr.name), attr.start + 'class:'.length, inner));
    }
  }, inner.element === true), inner.element === true);
  return inner;
}

export const svelteScriptLang = (script: Node): ScriptLang => {
  const lang = (script.attributes ?? []).find((a: Node) => a.name === 'lang')?.value?.[0]?.data;
  return lang === 'ts' || lang === 'tsx' || lang === 'jsx' ? lang : 'js';
};

export function svelteScripts(ast: Node, text: string): { code: string; lang: ScriptLang }[] {
  return [ast.module, ast.instance].flatMap((s: Node | null) =>
    isNode(s) && isNode(s.content) ? [{ code: text.slice(s.content.start, s.content.end), lang: svelteScriptLang(s) }] : []);
}

export function svelteStyleBlocks(ast: Node): StyleBlock[] {
  const css = ast.css as Node | null;
  if (!css || typeof css.content?.styles !== 'string') return [];
  const lang = (css.attributes ?? []).find((a: Node) => a.name === 'lang')?.value?.[0]?.data;
  return [{ css: css.content.styles, lang: typeof lang === 'string' ? lang.toLowerCase() : null }];
}

// Names a template introduces: {#each} context and index, {@const}, {#snippet} name and parameters, {:then}/{:catch}, let:.
function templateNames(root: unknown, out: Set<string>): void {
  const names = (pattern: unknown) => {
    const found: string[] = [];
    patternNames(pattern, found);
    for (const n of found) out.add(n);
  };
  walkTree(root, null, (node) => {
    switch (node.type) {
      case 'EachBlock': names(node.context); if (typeof node.index === 'string') out.add(node.index); break;
      case 'ConstTag': for (const d of node.declaration?.declarations ?? []) names(d.id); break;
      case 'SnippetBlock': names(node.expression); for (const prm of node.parameters ?? []) names(prm); break;
      case 'AwaitBlock': names(node.value); names(node.error); break;
      case 'LetDirective': if (isNode(node.expression)) names(node.expression); else out.add(String(node.name)); break;
      default: break;
    }
    return null;
  });
}

/** The style sites of a parsed Svelte component; `decode` is how Svelte decodes a character reference (svelteParse). */
export function svelteSitesOf(file: string, text: string, ast: Node, sink: ClassSink = {}, decode: (reference: string) => string = decodeAsHtml): StyleSite[] {
  const programs = [ast.module, ast.instance].flatMap((s: Node | null) => (isNode(s) && isNode(s.content) ? [s.content] : []));
  const shadowed = new Set<string>();
  templateNames(ast.fragment, shadowed);
  const scan = newScan(file, text, collectBindings(programs.map((root) => ({ root, base: 0 })), shadowed), '', collectClassFns(programs, sink.helpers), sink);
  scan.decode = decode;
  walk(ast.fragment, scan, rootState());
  // the script blocks too (PR #14 row 9): offsets in Svelte's AST are the file's own
  for (const program of programs) walkJs(program, scan, 0, rootState());
  return sitesOf(scan);
}
