// How deep a script nests, read before a native parser recurses over it (PR #16 round 8, rows 1, 5 and 12). oxc-parser
// and @astrojs/compiler-rs parse by native recursion and abort the whole process, a stack overflow no exception reports,
// past a few thousand nested brackets or elements: oxc at about 5,000 nested `(` or `[`, Astro's compiler at about 5,000
// nested elements or brackets. A file nested deeper than MAX_NESTING is refused before it reaches one, as an error unit.

/** The deepest nesting izzy-ds hands a native parser: well inside the depths they survive. */
export const MAX_NESTING = 2000;

/**
 * The most a chain of operators may cost, in the units below (hardening row 6): `a=a=a=…`, `1+1+1+…`, `!!!!…`, `()=>()=>…`,
 * `a?b:a?b:…`, `A<A<A<…`, `else if` chains and the like nest the tree as deep as brackets do, with no bracket to count.
 * Probed on oxc-parser 0.155.0 (child processes, 256 MB, tsx; red/row6-oxc-limits.txt), the process aborts at 57,000 of
 * `+1`, `!` or ` as b` (the cheapest, one unit each), 37,600 `await `, 26,400 `else `, 21,000 `new `, 16,900 `a=`, 11,400 `()=>`,
 * 12,500 `a?b:` and 5,700 `A<`. A cost weighs each by how few of it the parser survives (WEIGHTS): the light operators one
 * unit, `=`, `?`, `:` and the keywords above five, a `<` after a name ten (a type argument nests like a bracket). The limit is
 * half the cheapest abort, so that this and the 2,000 brackets of MAX_NESTING together (38% of the stack) stay under it. A
 * chain of 25,000 string joins, which a bundle holds, is read; one of 5,800 assignments is not.
 */
export const MAX_CHAIN = 28_000;

/** A file too deeply nested for its parser: an error unit, never a crash. */
export class NestingError extends Error {
  constructor(what: string, parser: string, limit = MAX_NESTING) {
    super(`${what} nest more than ${limit.toLocaleString('en-US')} deep, which ${parser} can't parse without crashing; izzy-ds can't check this file`);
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
  return scriptShape(code, jsx).nesting;
}

// A chain's cost (MAX_CHAIN): what each operator character and operator keyword adds, by how few of it oxc survives.
const LIGHT = 1;
const HEAVY = 5;
const OPERATOR_COST: Readonly<Record<string, number>> = {
  '+': LIGHT, '-': LIGHT, '*': LIGHT, '/': LIGHT, '%': LIGHT, '&': LIGHT, '|': LIGHT, '^': LIGHT, '~': LIGHT, '!': LIGHT, '>': LIGHT,
  '=': HEAVY, '?': HEAVY, ':': HEAVY,
};
// `<` after a name is a type argument or a comparison; after anything else (`>` of a tag, `(`) it is markup, which nests as
// elements do and is counted there
const TYPE_ARGUMENT_COST = 10;
// A statement head (`if (a)`, `while (a)`, `for (;;)`, `with (a)`, `do`) nests the statement after it without a bracket
// that stays open: oxc aborts at 26,000 nested `if`, `while`, `do` or `with` heads and 16,300 `for` heads (hardening round 3,
// finding 2; r3/probes/oxc-shapes-e3071d7.txt), so each is HEAVY. The `if` of an `else if` costs nothing more: its `else`
// is counted.
const WORD_COST: Readonly<Record<string, number>> = {
  typeof: LIGHT, void: LIGHT, delete: LIGHT, as: LIGHT, satisfies: LIGHT, in: LIGHT, instanceof: LIGHT, keyof: LIGHT, extends: LIGHT,
  new: HEAVY, await: HEAVY, yield: HEAVY, else: HEAVY,
  if: HEAVY, while: HEAVY, for: HEAVY, with: HEAVY, do: HEAVY,
};
// A keyword before a line break that takes an operand or continues the statement: no value ends at it, so the line break
// is no statement boundary. (Also: no `<` after one of these is a type argument.)
const TAKES_OPERAND = new Set(['new', 'await', 'typeof', 'void', 'delete', 'yield', 'in', 'of', 'instanceof', 'as', 'satisfies', 'extends', 'implements', 'else', 'catch', 'finally', 'while', 'case', 'do', 'return', 'throw', 'import', 'export', 'default', 'from', 'keyof', 'readonly']);
// A word that begins a line and goes on with the statement before it (hardening round 3, finding 1): a binary keyword, or
// the rest of an `if`, `try`, `do`, class or import statement. Any other word after a value begins a new statement, as
// ASI reads it: `a = 1\nexport const b = 2` is two statements, so semicolon-free code is never one long chain.
const CONTINUES_LINE = new Set(['in', 'of', 'instanceof', 'as', 'satisfies', 'extends', 'implements', 'else', 'catch', 'finally', 'while', 'from']);

/**
 * How a script nests (`nesting`, as scriptNesting counts it) and how long its longest chain of operators is (`chain`,
 * MAX_CHAIN): in the same one pass. A chain's cost is counted per bracket level, as the sum over the levels open, and starts again
 * at a `;` (not one before `else`), a `,` (keeping the cost of the type arguments it is in), and at a line break that ends a
 * statement: after a value, with a word or a literal next that is no keyword continuing a statement (so a line that begins
 * or ends with an operator, or begins with `.`, goes on). With `ts`, the `>` that closes plain type arguments (names, `.`,
 * `,`, `[]`) ends a value too, as TypeScript reads `a<b>` before a line break: an instantiation expression, its own
 * statement (`items: Array<Item>` members of a semicolon-free type). In JavaScript the same text is a comparison chain:
 * oxc aborts at 29,125 lines of `a<b>`, and survives 512,000 of them as TS (round 3, r3/probes). It may count more than
 * the tree is deep (`===` is three operators), never less on code a parser accepts.
 */
export function scriptShape(code: string, jsx: boolean, ts = false): { nesting: number; chain: number } {
  let deepest = 0;
  let depth = 0; // every open bracket and element, in every frame
  const ops: number[] = [0]; // the chain's units at each open bracket level, in every code frame
  // At each level, the type-argument `<`s open (`angles`), and whether all of them hold only names, `.`, `,` and `[]`
  // (`plain`): `A<B, A<B, …>>` nests as deep as its `<`s, so a `,` inside them keeps their cost (hardening round 3, finding 2)
  const angles: number[] = [0];
  const plain: boolean[] = [true];
  let typeClosed = false; // whether the last token is a `>` that closed plain type arguments
  let chainTotal = 0;
  let chainDeepest = 0;
  const top = () => ops.length - 1;
  const unit = (cost: number) => {
    ops[top()]! += cost;
    chainTotal += cost;
    if (chainTotal > chainDeepest) chainDeepest = chainTotal;
  };
  // the chain starts again at this level; `keep` the cost of the type arguments still open (a `,` between them)
  const restart = (keep = false) => {
    const left = keep ? angles[top()]! * TYPE_ARGUMENT_COST : 0;
    chainTotal -= ops[top()]! - left;
    ops[top()] = left;
    if (!keep) angles[top()] = 0;
  };
  const openLevel = () => {
    if (angles[top()]! > 0) plain[top()] = false; // a bracket in type arguments: no plain type, maybe an expression
    ops.push(0);
    angles.push(0);
    plain.push(true);
  };
  const closeLevel = () => {
    if (ops.length > 1) {
      chainTotal -= ops.pop()!;
      angles.pop();
      plain.pop();
    }
  };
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
  const push = (into: string[], c: string, level = true) => {
    into.push(c);
    depth++;
    deepest = Math.max(deepest, depth);
    if (level) openLevel();
  };
  const pop = (from: string[], c: string, level = true): boolean => {
    if (from.length > 0 && CLOSER[from[from.length - 1]!] === c) {
      from.pop();
      depth--;
      if (level) closeLevel();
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
        openLevel();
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
        openLevel();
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
        openLevel();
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
        push(frame.local, c, false);
        i++;
      } else if (c === ')' || c === ']') {
        pop(frame.local, c, false);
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
      const arrayType = c === '[' && code[i + 1] === ']' && angles[top()]! > 0 && plain[top()]!; // `Array<B[]>` stays plain
      push(frame.brackets, c);
      if (arrayType) plain[top() - 1] = true;
      previous = c;
      typeClosed = false;
      i++;
    } else if (c === ')' || c === ']' || c === '}') {
      if (c === '}' && frame.expression && frame.brackets.length === 0) {
        frames.pop(); // the expression's own `}`
        closeLevel();
        depth--;
        previous = 'x';
      } else {
        const closed = pop(frame.brackets, c);
        if (c === ')') afterHead = closed && frame.heads.pop() === true;
        previous = c;
        typeClosed = false;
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
      const word = code.slice(i, end);
      const cost = WORD_COST[word];
      if (cost !== undefined && Object.hasOwn(WORD_COST, word) && !(word === 'if' && previous === 'else')) {
        unit(cost);
        if (angles[top()]! > 0) plain[top()] = false;
      }
      previous = word;
      typeClosed = false;
      i = end;
    } else if (c === '\n') {
      // a line break after a value, before a word or a literal that continues no statement, ends the statement
      if (endsValue(previous) || (previous === '>' && typeClosed)) {
        let next = i + 1;
        while (next < code.length && /\s/.test(code[next]!)) next++;
        let end = next;
        while (end < code.length && isWordChar(code[end])) end++;
        if (end > next && !CONTINUES_LINE.has(code.slice(next, end))) restart();
        else if (end === next && (code[next] === '"' || code[next] === "'" || code[next] === '`')) restart();
      }
      i++;
    } else {
      let closes = false;
      // a `;` before `else` ends no chain: `if (a) x; else if (a) x; else …` nests each `if` in the `else` before it
      if (c === ';') {
        if (!elseNext(code, i + 1)) restart();
      } else if (c === ',') restart(true);
      else if (c === '<') {
        if (isWordChar(previous[0]) && !TAKES_OPERAND.has(previous)) {
          unit(TYPE_ARGUMENT_COST);
          if (angles[top()]!++ === 0) plain[top()] = true;
        }
      } else if (c === '>' && previous !== '=' && angles[top()]! > 0) {
        unit(OPERATOR_COST[c]!);
        angles[top()]!--;
        closes = ts && plain[top()]!;
      } else if (Object.hasOwn(OPERATOR_COST, c)) {
        unit(OPERATOR_COST[c]!);
        if (angles[top()]! > 0) plain[top()] = false;
      }
      if (!/\s/.test(c)) {
        previous = c;
        typeClosed = closes;
      }
      i++;
    }
  }
  return { nesting: deepest, chain: chainDeepest };
}

/** What a script is too deep in for oxc-parser (nesting or a chain), as NestingError says it; null when it is neither. */
export function scriptRefusal(code: string, jsx: boolean, ts = false): { what: string; limit: number } | null {
  const { nesting, chain } = scriptShape(code, jsx, ts);
  if (nesting > MAX_NESTING) return { what: 'brackets and elements', limit: MAX_NESTING };
  if (chain > MAX_CHAIN) return { what: 'chained operators and keywords', limit: MAX_CHAIN };
  return null;
}

// Whether the last token ends a value (a word that is no keyword, a literal, a closing bracket): the place a statement may end.
function endsValue(previous: string): boolean {
  if (previous === ')' || previous === ']' || previous === '}' || previous === 'x') return true;
  return isWordChar(previous[0]) && !TAKES_OPERAND.has(previous);
}

// Whether the next token after `from` (past whitespace and comments) is the word `else`.
function elseNext(code: string, from: number): boolean {
  let i = from;
  for (;;) {
    while (i < code.length && /\s/.test(code[i]!)) i++;
    if (code.startsWith('//', i)) {
      const end = code.indexOf('\n', i);
      if (end === -1) return false;
      i = end + 1;
    } else if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) return false;
      i = end + 2;
    } else break;
  }
  return code.startsWith('else', i) && !isWordChar(code[i + 4]);
}
