// Astro files (Plan 4 Task 5): @astrojs/compiler-rs `parse` gives an ESTree/JSX AST with file offsets.
import { packageRoot } from '../../../../core/package-root.js';
import type { WebProject } from '../../project.js';
import { importFromProject, resolveFromProject, ToolMissingError } from '../../tools.js';
import { collectBindings, collectClassFns, isNode, newScan, rootState, sitesOf, walkJs, walkTree, type ClassSink, type Node, type ScriptLang } from './jsx.js';
import type { ScriptBlock, StyleBlock, StyleSite } from './index.js';
import path from 'node:path';
import { MAX_CHAIN, MAX_NESTING, NestingError, scriptShape } from './nesting.js';

// @astrojs/compiler-rs 0.5.2's diagnostic: label offsets are UTF-8 bytes (evidence: review1 probe-label-offsets)
interface AstroDiagnostic { severity: string; labels?: { start: number }[] }
interface AstroCompiler {
  parse(input: string): { ast: Node; diagnostics?: AstroDiagnostic[] };
}
// own: the compiler came with the project's astro, so it is the one that builds the project
const loaded = new Map<string, Promise<{ compiler: AstroCompiler; own: boolean }>>();

// Resolved from the project's `astro` (so the versions match), else from this package.
export async function loadAstro(p: WebProject): Promise<AstroCompiler> {
  return (await loadAstroCompiler(p)).compiler;
}

function loadAstroCompiler(p: WebProject): Promise<{ compiler: AstroCompiler; own: boolean }> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = (async () => {
      const name = '@astrojs/compiler-rs';
      try {
        return { compiler: await importFromProject<AstroCompiler>(path.dirname(resolveFromProject(p.dir, 'astro', p.root)), name, p.root), own: true };
      } catch (err) {
        if (!(err instanceof ToolMissingError)) throw err;
      }
      try {
        return { compiler: await importFromProject<AstroCompiler>(packageRoot(), name), own: false };
      } catch (err) {
        if (!(err instanceof ToolMissingError)) throw err;
        throw new ToolMissingError(name, `${name} is installed neither with the project's astro nor with izzy-ds; Astro files cannot be scanned.`);
      }
    })();
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

/**
 * The deepest element nesting @astrojs/compiler-rs is handed (PR #16 rounds 7 and 8): its parser recurses natively, and
 * aborts the whole process (a native stack overflow, not an exception) past about 5,000 nested elements. The depth is
 * read first (astroNesting), one pass and no recursion, so that it may count more than the compiler nests, never less: a
 * file it over-counts is refused with an error unit, one it under-counted would crash the run.
 */
export const MAX_ASTRO_NESTING = MAX_NESTING;
const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
// HTML's void elements and raw-text elements, by their exact lowercase names (PR #16 round 9, row 2). Astro reads any other
// spelling (`<BR>`, `<Br>`, `<INPUT>`, `<Foo.Bar>`, `<SCRIPT>`, `<Style>`) as a component, whose children are markup and
// nest: probed with @astrojs/compiler-rs, 6,000 nested `<BR>`, or 6,000 elements inside one `<SCRIPT>` or `<Style>`, abort
// the process. When unsure, a tag nests (round 8's over-count rule).
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style']);
const isNameStart = (c: string | undefined) => c !== undefined && /[A-Za-z]/.test(c);
const isNameChar = (c: string | undefined) => c !== undefined && /[\w:.\-$@]/.test(c);

// What the reader is in: markup (the template, or the children of an element opened in an expression, `owner`, whose
// close ends it); an expression or attribute expression (`brackets` open inside it); a template literal in one; an opening
// tag's attributes. `base`: how many elements were open when it began.
type Frame =
  | { kind: 'markup'; base: number; owner?: string }
  | { kind: 'code'; base: number; brackets: string[]; from: number | null }
  | { kind: 'template' }
  | { kind: 'tag'; name: string; inCode: boolean };

/**
 * The deepest element nesting of an Astro file, as its compiler nests it or more (PR #16 round 8, rows 1 and 12):
 * - only the template is read: the frontmatter (`---` … `---`), comments and the raw content of `<script>` and `<style>`
 *   are skipped, so a type argument there (`Array<Row>`) is no element;
 * - a tag is void or raw text only by HTML's exact lowercase name (round 9, row 2): `<BR>` and `<SCRIPT>` are components;
 * - every opening tag that isn't void or self-closing nests, and only an explicit close of the innermost open element
 *   un-nests: no implicit closing, so `<p><p>` or `<li><li>` nests, as Astro's compiler nests it (a file with more than
 *   2,000 unclosed `<li>` or `<p>` is refused);
 * - elements written inside an expression (`{cond && <p>…</p>}`) nest too, as the compiler parses them: an expression is
 *   read as code (its strings, template literals and comments skipped), an element in it opens markup again, and a close
 *   there never un-nests an element opened outside it. A `<` that starts a type argument in an expression reads as an
 *   element: more, never less;
 * - the compiler parses the frontmatter, each `<script>` and each expression as code, by the same native recursion, so
 *   their brackets nest too: an expression's own, and the frontmatter's and each script's (scriptNesting), on top of the
 *   elements around them.
 */
export function astroNesting(text: string): number {
  return astroShape(text).nesting;
}

/**
 * astroNesting, and the longest chain of operators in the frontmatter and the scripts (hardening row 6, MAX_CHAIN): the
 * compiler aborts on a long one as oxc-parser does (probed on @astrojs/compiler-rs: 80,000 `a=` or `()=>`, never 20,000), and in
 * each markup expression and attribute expression (round 2, row 12: the same abort, exit 139): the compiler parses each
 * outermost `{…}` alone, so each is read alone, once, from its `{` to its own `}` (or the text's end), by scriptShape with
 * `jsx`: the elements and expressions inside it are read there, and not again.
 */
export function astroShape(text: string): { nesting: number; chain: number } {
  let i = 0;
  let deepest = 0;
  let chain = 0;
  const fence = /^\s*---/.exec(text);
  if (fence !== null) {
    const close = /\n---/g;
    close.lastIndex = fence[0].length;
    const end = close.exec(text);
    if (end !== null) {
      const shape = scriptShape(text.slice(fence[0].length, end.index), true, true);
      deepest = shape.nesting;
      chain = shape.chain;
      const line = text.indexOf('\n', end.index + 4);
      i = line === -1 ? text.length : line; // past the closing fence's line
    }
  }
  const elements: string[] = [];
  let brackets = 0; // the brackets open in every expression
  let openExpressions = 0; // the expressions open, in every frame
  const measured = (frame: Frame, end: number) => {
    if (frame.kind === 'code' && frame.from !== null) chain = Math.max(chain, scriptShape(text.slice(frame.from, end), true, true).chain);
  };
  const frames: Frame[] = [{ kind: 'markup', base: 0 }];
  const nameAt = (at: number) => {
    let end = at;
    while (end < text.length && isNameChar(text[end])) end++;
    return text.slice(at, end);
  };
  // An opening tag nests from its `<`, so an element written in one of its attribute expressions nests inside it; at
  // its `>`, a void element un-nests, raw text is skipped to its close, and an element opened in an expression has
  // markup children.
  const begin = (at: number, inCode: boolean) => {
    const name = nameAt(at + 1);
    elements.push(name);
    deepest = Math.max(deepest, elements.length + brackets);
    frames.push({ kind: 'tag', name, inCode });
    i = at + 1 + name.length;
  };
  // an expression, an attribute expression or a template literal's `${…}`: code, itself one level
  const openCode = (from: number) => {
    // only the outermost expression is measured: `from` is null in one inside another, which scriptShape reads as part of it
    frames.push({ kind: 'code', base: elements.length, brackets: [], from: openExpressions++ === 0 ? from : null });
    brackets++;
    deepest = Math.max(deepest, elements.length + brackets);
  };
  const open = (name: string, inCode: boolean) => {
    if (VOID_ELEMENTS.has(name)) {
      elements.pop();
    } else if (!inCode && RAW_TEXT.has(name)) {
      elements.pop();
      // raw text up to its own close, found in one search from here; a script's own brackets nest under its element
      const closing = new RegExp(`</${name}`, 'gi');
      closing.lastIndex = i;
      const found = closing.exec(text);
      const end = found === null ? text.length : found.index;
      if (name === 'script') {
        const shape = scriptShape(text.slice(i, end), false, true);
        deepest = Math.max(deepest, elements.length + 1 + brackets + shape.nesting);
        chain = Math.max(chain, shape.chain);
      }
      i = end;
    } else if (inCode) {
      frames.push({ kind: 'markup', base: elements.length, owner: name });
    }
  };
  while (i < text.length) {
    const frame = frames[frames.length - 1]!;
    const c = text[i]!;
    if (frame.kind === 'markup') {
      if (c === '{') {
        openCode(i + 1);
        i++;
      } else if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i + 4);
        i = end === -1 ? text.length : end + 3;
      } else if (c === '<' && text[i + 1] === '/') {
        const name = nameAt(i + 2);
        const end = text.indexOf('>', i + 2);
        i = end === -1 ? text.length : end + 1;
        if (elements.length > frame.base && elements[elements.length - 1] === name) elements.pop();
        else if (frame.owner === name && elements.length === frame.base) {
          elements.pop();
          frames.pop();
        }
      } else if (c === '<' && (isNameStart(text[i + 1]) || text[i + 1] === '>')) {
        begin(i, false);
      } else {
        i++;
      }
    } else if (frame.kind === 'tag') {
      if (c === '>') {
        frames.pop();
        i++;
        open(frame.name, frame.inCode);
      } else if (c === '/' && text[i + 1] === '>') {
        frames.pop(); // self-closing
        elements.pop();
        i += 2;
      } else if (c === '"' || c === "'") {
        const end = text.indexOf(c, i + 1);
        i = end === -1 ? text.length : end + 1;
      } else if (c === '`') {
        frames.push({ kind: 'template' });
        i++;
      } else if (c === '{') {
        openCode(i + 1);
        i++;
      } else {
        i++;
      }
    } else if (frame.kind === 'template') {
      if (c === '\\') i += 2;
      else if (c === '`') {
        frames.pop();
        i++;
      } else if (c === '$' && text[i + 1] === '{') {
        openCode(i + 2);
        i += 2;
      } else {
        i++;
      }
    } else if (c === '"' || c === "'") {
      // a string in an expression: to its close, or its line's end
      let at = i + 1;
      for (; at < text.length && text[at] !== c && text[at] !== '\n'; at++) if (text[at] === '\\') at++;
      i = at + 1;
    } else if (c === '`') {
      frames.push({ kind: 'template' });
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end + 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (c === '(' || c === '[' || c === '{') {
      frame.brackets.push(c);
      brackets++;
      deepest = Math.max(deepest, elements.length + brackets);
      i++;
    } else if (c === ')' || c === ']' || c === '}') {
      i++;
      const open = frame.brackets[frame.brackets.length - 1];
      if (open !== undefined && CLOSER[open] === c) {
        frame.brackets.pop();
        brackets--;
      } else if (c === '}' && frame.brackets.length === 0) {
        elements.length = frame.base; // an expression's own elements close inside it
        frames.pop();
        brackets--;
        openExpressions--;
        measured(frame, i - 1);
      }
    } else if (c === '<' && (isNameStart(text[i + 1]) || text[i + 1] === '>')) {
      begin(i, true);
    } else {
      i++;
    }
  }
  for (const frame of frames) measured(frame, text.length); // an expression the text ends in
  return { nesting: deepest, chain };
}

/**
 * The file's tree. `refused`: the compiler reports an error, and the tree it gives then may be partial (a frontmatter
 * or a <script> with a syntax error comes back empty, and what follows a template error may be missing), so whoever
 * needs everything the file says must not read it as that.
 *
 * Review round 1, Z04: with the project's own compiler (Astro 7.4.2 depends on compiler-rs and its compile.js throws on
 * any error diagnostic) every error counts: Astro can't build the file either. With the kit's fallback, for a project
 * whose astro brings another compiler (Astro 6 and older use the Go one, which accepts `<li>one<li>two`), an error
 * counts only where it can hide an import: the frontmatter was not read, or a `<script>` starts at or after the error.
 */
export async function astroAst(text: string, p: WebProject): Promise<{ ast: Node; refused: boolean }> {
  const { compiler, own } = await loadAstroCompiler(p);
  const shape = astroShape(text);
  if (shape.nesting > MAX_ASTRO_NESTING) throw new NestingError('elements and brackets', '@astrojs/compiler-rs');
  if (shape.chain > MAX_CHAIN) throw new NestingError('chained operators and keywords', '@astrojs/compiler-rs', MAX_CHAIN);
  const { ast, diagnostics = [] } = compiler.parse(text);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  if (errors.length === 0) return { ast, refused: false };
  return { ast, refused: own || hidesImports(text, ast, errors) };
}

// Whether a fallback compiler's errors may have left out something the file imports (astroAst).
function hidesImports(text: string, ast: Node, errors: AstroDiagnostic[]): boolean {
  const bytes = Buffer.from(text, 'utf8');
  const at = (byte: number) => bytes.subarray(0, byte).toString('utf8').length; // a UTF-8 offset as a string index
  const starts = errors.flatMap((e) => (e.labels ?? []).map((l) => at(l.start)));
  if (starts.length < errors.length) return true; // an error that says nowhere: it may be anywhere
  const first = Math.min(...starts);
  const fm = ast.frontmatter as Node | undefined;
  if (fm !== undefined && isNode(fm.program)) {
    if (first < (fm.end as number)) return true; // an error in the frontmatter
    const fence = text.slice(fm.start as number, fm.end as number).replace(/^\uFEFF?\s*---/, '').replace(/---\s*$/, '');
    if (fm.program.start === fm.program.end && fence.trim() !== '') return true; // a frontmatter the tree came back without
  }
  // a <script> at or after the error, or one the error stands in
  const lastAt = (re: RegExp, s: string) => Math.max(-1, ...[...s.matchAll(re)].map((m) => m.index));
  const before = text.slice(0, first);
  if (lastAt(/<script[\s>/]/gi, before) > lastAt(/<\/script\s*>/gi, before)) return true;
  return /<script[\s>/]/i.test(text.slice(first));
}

/** The style sites of a parsed Astro file. */
export function astroSitesOf(file: string, text: string, ast: Node, sink: ClassSink = {}): StyleSite[] {
  const scan = newScan(file, text, collectBindings([{ root: ast, base: 0 }]), '', collectClassFns(ast, sink.helpers), sink);
  walkJs(ast, scan, 0, rootState());
  return sitesOf(scan);
}

const elementName = (n: Node): string => (n.type === 'JSXElement' ? String(n.openingElement?.name?.name ?? '') : '');

// Every element called `tag` anywhere in the tree, in source order (walkTree: PR #16 round 7, row 15).
function elementsNamed(root: unknown, tag: string): Node[] {
  const out: Node[] = [];
  walkTree(root, null, (node) => {
    if (elementName(node) === tag) out.push(node);
    return null;
  });
  return out;
}

export function astroScriptsOf(ast: Node, text: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const program = ast.frontmatter?.program as Node | undefined;
  if (program) blocks.push({ code: text.slice(program.start, program.end), lang: 'ts', frontmatter: true });
  for (const el of elementsNamed(ast.body, 'script')) {
    for (const child of el.children ?? []) {
      if (child.type === 'AstroScript' && isNode(child.program)) blocks.push({ code: text.slice(child.program.start, child.program.end), lang: 'ts' });
    }
  }
  return blocks;
}

/**
 * The `src` of each `<script>` Astro bundles (review round 1, Z01): Astro processes a script whose only attribute is `src`
 * (docs: "Astro will not process a `<script>` tag if it has any attribute other than `src`"; @astrojs/compiler-rs 0.5.2's
 * transform hoists exactly those, and none with `is:inline`, `type`, `defer` or a spread) and Vite imports the file.
 * null: a `src` written as an expression, which can't be read without running the file.
 */
export function astroScriptSources(ast: Node): (string | null)[] {
  const out: (string | null)[] = [];
  for (const el of elementsNamed(ast.body, 'script')) {
    const attrs = (el.openingElement?.attributes ?? []) as Node[];
    const only = attrs.length === 1 ? attrs[0]! : undefined;
    if (only?.type !== 'JSXAttribute' || only.name?.type !== 'JSXIdentifier' || only.name.name !== 'src' || only.value === null) continue;
    out.push(only.value?.type === 'Literal' && typeof only.value.value === 'string' ? only.value.value : null);
  }
  return out;
}

export function astroStyleBlocksOf(ast: Node, text: string): StyleBlock[] {
  return elementsNamed(ast.body, 'style').map((el) => ({
    css: text.slice(el.openingElement.end, el.closingElement?.start ?? el.end),
    lang: /\blang\s*=\s*["']?([a-z]+)/i.exec(text.slice(el.start, el.openingElement.end))?.[1]?.toLowerCase() ?? null,
  }));
}
