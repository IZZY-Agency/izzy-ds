// The adoption scan's style reader (Plan 4 Task 14; rebuilt in PR #44 review 1, design in the ledger's
// evidence/review1/design.md). The scan never loads a project's parser (postcss-scss, postcss-less, the Astro, Vue or
// Svelte compiler): those live in the project's node_modules, and loading one runs the project's code. So it reads CSS,
// SCSS and Less at the token level, with the CSS tokenizer the kit ships (@csstools/css-tokenizer): comments, strings,
// url() tokens and escapes are the tokenizer's. SCSS and Less `//` comments, which CSS doesn't have, end at the line's
// end, where a new streaming tokenizer starts. One forward pass, linear in the tokens; it never throws on text it can't
// read, and that text holds no declaration.
import { tokenizer, TokenType, type CSSToken } from '@csstools/css-tokenizer';
import { asciiLower } from '../source/css-tokens.js';

export interface ScannedDeclaration {
  prop: string; // the name as CSS reads it: an identifier decoded (`--br\61 nd` is `--brand`), `$gap`, `@gap`, or as written when interpolated (`#{$p}`)
  written: string; // the name as written
  standard: boolean; // a CSS property name: not `$x`, `@x`, interpolated or a Less merge (`x+`), as stylelint's isStandardSyntaxProperty reads it
  value: string; // the source text from the value's first to its last significant token, without `!important` / `!default` / `!global`
  offset: number; // of the name's first character, in the reader's text plus `base`
  valueOffset: number; // of the value's first character (the end of the declaration when the value is empty)
  inTheme: boolean; // inside a Tailwind `@theme` block, at any depth
  inPage: boolean; // inside `@page`, at any depth
  inRoot: boolean; // directly in a rule whose selector is `:root` or `html` (where a project keeps global tokens)
}

export interface ScannedComment {
  text: string; // the whole comment, its delimiters included
  offset: number;
}

export interface ReaderOptions {
  lineComments: boolean; // SCSS and Less: `//` to the end of the line is a comment
  base?: number; // added to every offset (a <style> block's start in its file)
  steps?: { n: number }; // counts the reader's steps (tokens read, tokens revisited): linear-work tests
}

interface Token {
  type: TokenType;
  start: number; // in the reader's text
  end: number; // exclusive
  value: string | number | undefined; // an identifier's or at-keyword's name decoded, a delim's character
}

interface RuleFrame {
  rule: true;
  theme: boolean;
  page: boolean;
  root: boolean;
}
type Frame = RuleFrame | { rule: false }; // a brace that belongs to its statement: `#{}`, `@{}`, a custom property's `{}` value

const ROOT_SELECTOR = /^(?::root|html)(?:\s*,\s*(?::root|html))*$/i;
const FLAG_NAMES = new Set(['important', 'default', 'global']);
const LINE_END = /[\n\r\f]/g;

const insignificant = (t: Token | undefined) => t !== undefined && (t.type === TokenType.Whitespace || t.type === TokenType.Comment);
const isDelim = (t: Token | undefined, c: string) => t !== undefined && t.type === TokenType.Delim && t.value === c;

/** A stylesheet's declarations, in source order, and its comments. */
export function readStylesheet(text: string, options: ReaderOptions): { declarations: ScannedDeclaration[]; comments: ScannedComment[] } {
  const base = options.base ?? 0;
  const steps = options.steps ?? { n: 0 };
  const declarations: ScannedDeclaration[] = [];
  const comments: ScannedComment[] = [];
  const frames: Frame[] = [];
  let statement: Token[] = [];
  let depth = 0; // parentheses, functions and square brackets in the current statement

  let from = 0; // where the current streaming tokenizer starts in `text`
  let stream = tokenizer({ css: text });
  const next = (): Token | null => {
    for (;;) {
      if (stream.endOfFile()) return null;
      const t: CSSToken = stream.nextToken();
      steps.n++;
      if (t[0] === TokenType.EOF) return null;
      const start = t[2] + from;
      const token: Token = { type: t[0], start, end: t[3] + from + 1, value: (t[4] as { value?: string | number } | undefined)?.value };
      if (options.lineComments && token.type === TokenType.Delim && token.value === '/' && text[token.end] === '/') {
        LINE_END.lastIndex = token.end;
        const end = LINE_END.exec(text)?.index ?? text.length;
        comments.push({ text: text.slice(start, end), offset: start + base });
        from = end;
        stream = tokenizer({ css: text.slice(end) });
        return { type: TokenType.Whitespace, start, end, value: undefined };
      }
      if (token.type === TokenType.Comment) comments.push({ text: text.slice(start, token.end), offset: start + base });
      return token;
    }
  };

  const top = (): Frame | undefined => frames[frames.length - 1];
  const ruleTop = (): RuleFrame | undefined => {
    const f = top();
    return f?.rule === true ? f : undefined;
  };
  const end = () => {
    emit(statement);
    statement = [];
    depth = 0;
  };

  // The statement's significant tokens from `i` on, skipping whitespace and comments.
  const skip = (ts: readonly Token[], i: number) => {
    while (i < ts.length && insignificant(ts[i])) {
      steps.n++;
      i++;
    }
    return i;
  };

  // Whether the statement so far is a custom property declaration: `--name`, whitespace, `:`.
  const customProperty = (ts: readonly Token[]) => {
    const i = skip(ts, 0);
    const name = ts[i];
    if (name?.type !== TokenType.Ident || !String(name.value).startsWith('--')) return false;
    return ts[skip(ts, i + 1)]?.type === TokenType.Colon;
  };

  const emit = (ts: readonly Token[]) => {
    const first = skip(ts, 0);
    if (first >= ts.length) return;
    // the name: the tokens up to the first colon, with no whitespace between them
    let colon = first;
    while (colon < ts.length && ts[colon]!.type !== TokenType.Colon) {
      steps.n++;
      colon++;
    }
    if (colon >= ts.length) return;
    let nameEnd = colon;
    while (nameEnd > first && insignificant(ts[nameEnd - 1])) nameEnd--;
    const nameTokens = ts.slice(first, nameEnd);
    if (nameTokens.length === 0 || nameTokens.some(insignificant)) return;
    const written = text.slice(nameTokens[0]!.start, nameTokens[nameTokens.length - 1]!.end);
    const one = nameTokens.length === 1 ? nameTokens[0]! : null;
    let prop: string;
    let standard = false;
    if (one?.type === TokenType.Ident) {
      prop = String(one.value);
      standard = true;
    } else if (nameTokens.length === 2 && isDelim(nameTokens[0], '*') && nameTokens[1]!.type === TokenType.Ident) {
      // the legacy `*` hack: PostCSS reads it as the property after the `*` (an `_` hack is part of the identifier)
      prop = `*${String(nameTokens[1]!.value)}`;
      standard = true;
    } else if (one?.type === TokenType.AtKeyword) prop = `@${String(one.value)}`;
    else if (nameTokens.length === 2 && isDelim(nameTokens[0], '$') && nameTokens[1]!.type === TokenType.Ident) prop = `$${String(nameTokens[1]!.value)}`;
    else if (/[#@]\{/.test(written)) prop = written;
    else if (/^-?[A-Za-z_][\w-]*\+_?$/.test(written)) prop = written; // Less merge
    else return;

    // the value: its first to its last significant token, flags cut from the end
    let last = ts.length - 1;
    for (;;) {
      while (last > colon && insignificant(ts[last])) {
        steps.n++;
        last--;
      }
      const flag = ts[last];
      if (last <= colon || flag?.type !== TokenType.Ident || !FLAG_NAMES.has(asciiLower(String(flag.value)))) break;
      let bang = last - 1;
      while (bang > colon && insignificant(ts[bang])) {
        steps.n++;
        bang--;
      }
      if (!isDelim(ts[bang], '!')) break;
      last = bang - 1;
    }
    const valueFirst = skip(ts, colon + 1);
    const empty = valueFirst > last;
    const value = empty ? '' : text.slice(ts[valueFirst]!.start, ts[last]!.end);
    const rule = ruleTop();
    declarations.push({
      prop,
      written,
      standard,
      value,
      offset: nameTokens[0]!.start + base,
      valueOffset: (empty ? ts[ts.length - 1]!.end : ts[valueFirst]!.start) + base,
      inTheme: rule?.theme ?? false,
      inPage: rule?.page ?? false,
      inRoot: rule?.root ?? false,
    });
  };

  const openRule = (prelude: readonly Token[]) => {
    const parent = ruleTop();
    const i = skip(prelude, 0);
    const at = prelude[i]?.type === TokenType.AtKeyword ? asciiLower(String(prelude[i]!.value)) : null;
    const selector = prelude
      .filter((t) => t.type !== TokenType.Comment)
      .map((t) => (t.type === TokenType.Whitespace ? ' ' : text.slice(t.start, t.end)))
      .join('')
      .trim();
    frames.push({ rule: true, theme: (parent?.theme ?? false) || at === 'theme', page: (parent?.page ?? false) || at === 'page', root: ROOT_SELECTOR.test(selector) });
  };

  for (let t = next(); t !== null; t = next()) {
    switch (t.type) {
      case TokenType.OpenParen:
      case TokenType.Function:
      case TokenType.OpenSquare:
        depth++;
        statement.push(t);
        continue;
      case TokenType.CloseParen:
      case TokenType.CloseSquare:
        depth = Math.max(0, depth - 1);
        statement.push(t);
        continue;
      default:
        break;
    }
    if (depth > 0) {
      statement.push(t);
      continue;
    }
    if (t.type === TokenType.OpenCurly) {
      const prev = statement[statement.length - 1];
      const interpolation = (isDelim(prev, '#') || isDelim(prev, '@')) && prev!.end === t.start;
      if (interpolation || top()?.rule === false || customProperty(statement)) {
        frames.push({ rule: false });
        statement.push(t);
      } else {
        openRule(statement);
        statement = [];
      }
    } else if (t.type === TokenType.CloseCurly) {
      if (top()?.rule === false) {
        frames.pop();
        statement.push(t);
      } else {
        end();
        frames.pop();
      }
    } else if (t.type === TokenType.Semicolon && top()?.rule !== false) end();
    else statement.push(t);
  }
  end();
  return { declarations, comments };
}

/** A stylesheet's declarations, in source order (readStylesheet). */
export const declarationsOf = (text: string, options: ReaderOptions): ScannedDeclaration[] => readStylesheet(text, options).declarations;
