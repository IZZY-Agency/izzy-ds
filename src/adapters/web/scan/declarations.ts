// The adoption scan's own declaration reader (Plan 4 Task 14). The scan never loads a project's parser (postcss-scss,
// postcss-less, the Astro, Vue or Svelte compiler): those live in the project's node_modules, and loading one runs the
// project's code. So it reads CSS, SCSS, Less and markup `<style>` blocks itself, tolerantly, in one linear pass:
// comments, strings and parentheses are skipped, a block opens at `{` and closes at `}`, and a declaration is the text
// before `;` or `}` that reads as `name: value`. It never throws on text it can't read; that text holds no declaration.
import { lineOf, lineStarts } from '../source/lines.js';

export interface ScannedDeclaration {
  prop: string; // as written: `margin-left`, `--bg`, `$gap`, `@gap`, `#{$p}`
  value: string; // trimmed, without `!important` / `!default` / `!global`
  line: number; // 1-based, of the property's first character
  inTheme: boolean; // inside a Tailwind `@theme` block
  inPage: boolean; // inside `@page` (property-layout-mappings skips those)
  inRoot: boolean; // directly in a rule whose selector is `:root` or `html` (where a project keeps global tokens)
}

interface Block {
  theme: boolean;
  page: boolean;
  root: boolean;
}
const ROOT_SELECTOR = /^(?::root|html)(?:\s*,\s*(?::root|html))*$/i;

const DECLARATION = /^(--[^\s:]+|[$@]?-?[A-Za-z_][\w-]*|[\w-]*#\{[^}]*\}[\w-]*)\s*:([\s\S]*)$/;
const FLAGS = /(?:\s*!\s*(?:important|default|global))+\s*$/i;

/**
 * The declarations of a stylesheet, in source order. `lineComments` treats `//` to the end of the line as a comment
 * (SCSS and Less); `firstLine` is the line `text` starts on in its file (a `<style>` block's).
 */
export function declarationsOf(text: string, lineComments: boolean, firstLine = 1): ScannedDeclaration[] {
  const starts = lineStarts(text);
  const out: ScannedDeclaration[] = [];
  const stack: Block[] = [];
  let parts: string[] = []; // the current segment without its comments
  let chunk = 0; // where the uncopied part of the current segment starts
  let first = -1; // offset of the segment's first character that isn't space or a comment
  let paren = 0;

  const flushChunk = (end: number) => {
    if (end > chunk) parts.push(text.slice(chunk, end));
  };
  const segment = (end: number): string => {
    flushChunk(end);
    const s = parts.join('');
    parts = [];
    return s;
  };
  const reset = (next: number) => {
    chunk = next;
    first = -1;
    paren = 0;
  };
  const emit = (raw: string, at: number) => {
    const m = DECLARATION.exec(raw.trim());
    if (m === null || at < 0) return;
    const value = m[2]!.replace(FLAGS, '').trim();
    if (value === '') return;
    out.push({
      prop: m[1]!,
      value,
      line: lineOf(starts, at) + firstLine - 1,
      inTheme: stack.some((b) => b.theme),
      inPage: stack.some((b) => b.page),
      inRoot: stack.at(-1)?.root ?? false,
    });
  };

  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '*') {
      flushChunk(i);
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 1;
      chunk = i + 1;
      continue;
    }
    if (lineComments && paren === 0 && c === '/' && text[i + 1] === '/') {
      flushChunk(i);
      const end = text.indexOf('\n', i + 2);
      i = end === -1 ? n : end - 1;
      chunk = i + 1;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') continue;
    if (first === -1 && c !== ';' && c !== '{' && c !== '}') first = i;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = Math.min(j, n - 1);
      continue;
    }
    if (c === '(') paren++;
    else if (c === ')') paren = Math.max(0, paren - 1);
    if (paren > 0) continue;
    if (c === '{') {
      const prev = text[i - 1];
      if (prev === '#' || prev === '@') {
        // SCSS `#{…}` and Less `@{…}` interpolation: part of the segment, not a block
        const end = text.indexOf('}', i + 1);
        i = end === -1 ? n : end;
        continue;
      }
      const header = segment(i).trim();
      stack.push({ theme: /^@theme\b/i.test(header), page: /^@page\b/i.test(header), root: ROOT_SELECTOR.test(header) });
      reset(i + 1);
    } else if (c === ';') {
      emit(segment(i), first);
      reset(i + 1);
    } else if (c === '}') {
      emit(segment(i), first);
      stack.pop();
      reset(i + 1);
    }
  }
  if (first !== -1) emit(segment(n), first);
  return out;
}

export interface StyleBlockAt {
  css: string;
  lang: string | null; // the `lang` attribute, lowercased
  offset: number; // where `css` starts in the file
}

const STYLE_OPEN = /<style(?=[\s>/])/gi;
const STYLE_CLOSE = /<\/style\s*>/gi;
const LANG = /\blang\s*=\s*["']?([\w-]+)/i;

/**
 * The `<style>` blocks of a markup file (HTML, Astro, Vue, Svelte), in one forward pass: each search starts where the
 * last ended, and an open tag without its `>` or a block without its `</style>` ends the search.
 */
export function styleBlocksIn(text: string): StyleBlockAt[] {
  const out: StyleBlockAt[] = [];
  STYLE_OPEN.lastIndex = 0;
  for (;;) {
    const open = STYLE_OPEN.exec(text);
    if (open === null) break;
    const gt = text.indexOf('>', open.index);
    if (gt === -1) break;
    STYLE_CLOSE.lastIndex = gt + 1;
    const close = STYLE_CLOSE.exec(text);
    if (close === null) break;
    const lang = LANG.exec(text.slice(open.index, gt))?.[1]?.toLowerCase() ?? null;
    out.push({ css: text.slice(gt + 1, close.index), lang, offset: gt + 1 });
    STYLE_OPEN.lastIndex = STYLE_CLOSE.lastIndex;
  }
  return out;
}
