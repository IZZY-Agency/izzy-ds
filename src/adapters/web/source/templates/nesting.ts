// How deep a script nests, read before a native parser recurses over it (PR #16 round 8, rows 1, 5 and 12). oxc-parser
// and @astrojs/compiler-rs parse by native recursion and abort the whole process, a stack overflow no exception reports,
// past a few thousand nested brackets or elements: oxc at about 5,000 nested `(` or `[`, Astro's compiler at about 5,000
// nested elements or brackets. A file nested deeper than MAX_NESTING is refused before it reaches one, as an error unit.

/** The deepest nesting izzy-ds hands a native parser: well inside the depths they survive. */
export const MAX_NESTING = 2000;

/** A file too deeply nested for its parser: an error unit, never a crash. */
export class NestingError extends Error {
  constructor(what: string, parser: string) {
    super(`${what} nest more than ${MAX_NESTING.toLocaleString('en-US')} deep, which ${parser} can't parse without crashing; izzy-ds can't check this file`);
    this.name = 'NestingError';
  }
}

const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
// The words after which a `/` starts a regular expression, never a division.
const BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
// The words whose parenthesised head may be followed by a statement, so a `/` after its `)` starts a regular expression.
const STATEMENT_HEADS = new Set(['if', 'while', 'for', 'with']);
const isWordChar = (c: string | undefined) => c !== undefined && /[\w$]/.test(c);
const isNameStart = (c: string | undefined) => c !== undefined && /[A-Za-z_$]/.test(c);

// What the reader is in: code (its own brackets, `braces` the `{`s it opened that close it when it is an expression); a
// template literal; a JSX element's opening tag; a JSX element's children (`owner`, the element whose close ends them;
// `local`, brackets in its text, which only its text closes).
type Frame =
  | { kind: 'code'; brackets: string[]; expression: boolean; heads: boolean[] }
  | { kind: 'template' }
  | { kind: 'tag' }
  | { kind: 'children'; owner: string; local: string[] };

/**
 * The deepest nesting of a script's brackets and, with `jsx`, its JSX elements: one pass, no recursion. It may count more
 * than the parser nests, never less, on any code a parser accepts, so that a file it over-counts is refused, never one it
 * under-counted parsed:
 * - strings, template literals (each `${…}` code again), comments and regular expressions are skipped; a `/` starts a
 *   regular expression where an expression may start (after punctuation, an operator, a keyword like `return`, or the
 *   `)` of an `if`, `while`, `for` or `with` head), else it divides;
 * - a closing bracket closes only the innermost open one of its kind;
 * - a JSX element opens where an expression may start; its children are text, where only `{…}` and elements nest, and a
 *   bracket in the text counts until its element closes, closed only by the text's own.
 */
export function scriptNesting(code: string, jsx: boolean): number {
  let deepest = 0;
  let depth = 0; // every open bracket and element, in every frame
  const frames: Frame[] = [{ kind: 'code', brackets: [], expression: false, heads: [] }];
  let previous = ''; // the last significant token in code: a word, or one punctuation character
  let afterHead = false; // whether the last `)` closed a statement head (`if (…)`)
  const regexAllowed = () => {
    if (previous === '') return true;
    if (previous === ')') return afterHead;
    if (previous === ']' || previous === '}') return false;
    if (isWordChar(previous[0])) return BEFORE_REGEX.has(previous);
    return true;
  };
  const push = (into: string[], c: string) => {
    into.push(c);
    depth++;
    deepest = Math.max(deepest, depth);
  };
  const pop = (from: string[], c: string): boolean => {
    if (from.length > 0 && CLOSER[from[from.length - 1]!] === c) {
      from.pop();
      depth--;
      return true;
    }
    return false;
  };
  const elementStart = (i: number) => code[i] === '<' && (isNameStart(code[i + 1]) || code[i + 1] === '>');
  let i = 0;
  while (i < code.length) {
    const frame = frames[frames.length - 1]!;
    const c = code[i]!;
    if (frame.kind === 'template') {
      if (c === '\\') i += 2;
      else if (c === '`') {
        frames.pop();
        previous = 'x'; // a value
        i++;
      } else if (c === '$' && code[i + 1] === '{') {
        frames.push({ kind: 'code', brackets: [], expression: true, heads: [] });
        depth++;
        deepest = Math.max(deepest, depth);
        previous = '';
        i += 2;
      } else i++;
      continue;
    }
    if (frame.kind === 'tag') {
      if (c === '"' || c === "'") {
        const end = code.indexOf(c, i + 1);
        i = end === -1 ? code.length : end + 1;
      } else if (c === '{') {
        frames.push({ kind: 'code', brackets: [], expression: true, heads: [] });
        depth++;
        deepest = Math.max(deepest, depth);
        previous = '';
        i++;
      } else if (c === '/' && code[i + 1] === '>') {
        frames.pop(); // self-closing: the element un-nests
        depth--;
        previous = 'x';
        i += 2;
      } else if (c === '>') {
        frames.pop();
        const owner = (frame as { name?: string }).name ?? '';
        frames.push({ kind: 'children', owner, local: [] });
        i++;
      } else i++;
      continue;
    }
    if (frame.kind === 'children') {
      if (c === '{') {
        frames.push({ kind: 'code', brackets: [], expression: true, heads: [] });
        depth++;
        deepest = Math.max(deepest, depth);
        previous = '';
        i++;
      } else if (c === '<' && code[i + 1] === '/') {
        let end = i + 2;
        while (end < code.length && code[end] !== '>') end++;
        const name = code.slice(i + 2, end).trim();
        i = end + 1;
        if (name === frame.owner) {
          depth -= frame.local.length + 1; // its text's brackets, and the element
          frames.pop();
          previous = 'x';
        }
      } else if (elementStart(i)) {
        let end = i + 1;
        while (end < code.length && /[\w:.\-$]/.test(code[end]!)) end++;
        const tag: Frame & { name?: string } = { kind: 'tag' };
        tag.name = code.slice(i + 1, end);
        frames.push(tag);
        depth++;
        deepest = Math.max(deepest, depth);
        i = end;
      } else if (c === '(' || c === '[') {
        push(frame.local, c);
        i++;
      } else if (c === ')' || c === ']') {
        pop(frame.local, c);
        i++;
      } else i++;
      continue;
    }
    // code
    if (c === '"' || c === "'") {
      let at = i + 1;
      for (; at < code.length && code[at] !== c && code[at] !== '\n'; at++) if (code[at] === '\\') at++;
      i = at + 1;
      previous = 'x';
    } else if (c === '`') {
      frames.push({ kind: 'template' });
      i++;
    } else if (c === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      i = end === -1 ? code.length : end + 1;
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
    } else if (c === '/' && regexAllowed()) {
      // a regular expression, to its unescaped `/` outside a class, or its line's end
      let at = i + 1;
      let inClass = false;
      for (; at < code.length && code[at] !== '\n'; at++) {
        const d = code[at];
        if (d === '\\') at++;
        else if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
      }
      i = at + 1;
      while (i < code.length && isWordChar(code[i])) i++; // its flags
      previous = 'x';
    } else if (c === '(' || c === '[' || c === '{') {
      // a `(` right after a statement head (`if (`) closes into a place where a regular expression may start
      if (c === '(') frame.heads.push(STATEMENT_HEADS.has(previous));
      push(frame.brackets, c);
      previous = c;
      i++;
    } else if (c === ')' || c === ']' || c === '}') {
      if (c === '}' && frame.expression && frame.brackets.length === 0) {
        frames.pop(); // the expression's own `}`
        depth--;
        previous = 'x';
      } else {
        const closed = pop(frame.brackets, c);
        if (c === ')') afterHead = closed && frame.heads.pop() === true;
        previous = c;
      }
      i++;
    } else if (jsx && elementStart(i) && regexAllowed()) {
      let end = i + 1;
      while (end < code.length && /[\w:.\-$]/.test(code[end]!)) end++;
      const tag: Frame & { name?: string } = { kind: 'tag' };
      tag.name = code.slice(i + 1, end);
      frames.push(tag);
      depth++;
      deepest = Math.max(deepest, depth);
      i = end;
    } else if (isWordChar(c)) {
      let end = i + 1;
      while (end < code.length && isWordChar(code[end])) end++;
      previous = code.slice(i, end);
      i = end;
    } else {
      if (!/\s/.test(c)) previous = c;
      i++;
    }
  }
  return deepest;
}
