// Kotlin source text helpers (Plan 6 Task 6).

/** Removes every backtick: 'DsColor.`is`' -> 'DsColor.is'. The one normalisation before comparing user-code symbols with registry names. */
export function kotlinSymbolKey(symbol: string): string {
  return symbol.replaceAll('`', '');
}

/** Offsets at which each line starts (line 1 first). */
export function lineStartsOf(src: string): number[] {
  const starts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === '\n') starts.push(k + 1);
  return starts;
}

/** The 1-based line holding `offset`, given `lineStartsOf` of the same text. */
export function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

type Frame = { kind: 'code'; depth: number } | { kind: 'str'; raw: boolean };

/**
 * A single-pass lexer for `//`, nested block comments, `"…"`, `"""…"""`, char literals and `${…}` (with brace depth).
 * `code` has the same length and line structure as `src`: comment text and string/char contents are blanked to
 * spaces (newlines kept), `${…}` code is kept. `comments` holds each comment's text with its starting line (1-based).
 */
export function splitKotlin(src: string): { code: string; comments: { text: string; line: number }[] } {
  const out = src.split('');
  const comments: { text: string; line: number }[] = [];
  const n = src.length;
  const lineStarts = lineStartsOf(src);
  const lineAt1 = (offset: number): number => lineAt(lineStarts, offset);
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };

  const stack: Frame[] = [{ kind: 'code', depth: 0 }];
  let i = 0;
  while (i < n) {
    const top = stack[stack.length - 1]!;
    const c = src[i]!;
    if (top.kind === 'code') {
      const next = src[i + 1];
      if (c === '/' && next === '/') {
        let end = src.indexOf('\n', i);
        if (end === -1) end = n;
        comments.push({ text: src.slice(i, end).replace(/\r$/, ''), line: lineAt1(i) });
        blank(i, end);
        i = end;
      } else if (c === '/' && next === '*') {
        let depth = 1;
        let k = i + 2;
        while (k < n && depth > 0) {
          if (src[k] === '/' && src[k + 1] === '*') {
            depth++;
            k += 2;
          } else if (src[k] === '*' && src[k + 1] === '/') {
            depth--;
            k += 2;
          } else k++;
        }
        comments.push({ text: src.slice(i, k), line: lineAt1(i) });
        blank(i, k);
        i = k;
      } else if (c === '"') {
        if (src.startsWith('"""', i)) {
          stack.push({ kind: 'str', raw: true });
          i += 3;
        } else {
          stack.push({ kind: 'str', raw: false });
          i++;
        }
      } else if (c === "'") {
        // char literal: 'x', '\'', 'A'
        let k = i + 1;
        if (src[k] === '\\') k += 2;
        else k += 1;
        const limit = Math.min(n, i + 12);
        while (k < limit && src[k] !== "'" && src[k] !== '\n') k++;
        if (src[k] === "'") {
          blank(i + 1, k);
          i = k + 1;
        } else i++;
      } else if (c === '`') {
        const nl = src.indexOf('\n', i);
        const close = src.indexOf('`', i + 1);
        i = close !== -1 && (nl === -1 || close < nl) ? close + 1 : i + 1;
      } else if (c === '{') {
        top.depth++;
        i++;
      } else if (c === '}') {
        if (top.depth > 0) top.depth--;
        else if (stack.length > 1) stack.pop();
        i++;
      } else i++;
    } else if (!top.raw) {
      if (c === '\\') {
        blank(i, Math.min(n, i + 2));
        i += 2;
      } else if (c === '"') {
        stack.pop();
        i++;
      } else if (c === '$' && src[i + 1] === '{') {
        stack.push({ kind: 'code', depth: 0 });
        i += 2;
      } else {
        blank(i, i + 1);
        i++;
      }
    } else if (c === '"') {
      let run = 0;
      while (src[i + run] === '"') run++;
      if (run >= 3) {
        blank(i, i + run - 3);
        stack.pop();
      } else blank(i, i + run);
      i += run;
    } else if (c === '$' && src[i + 1] === '{') {
      stack.push({ kind: 'code', depth: 0 });
      i += 2;
    } else {
      blank(i, i + 1);
      i++;
    }
  }
  return { code: out.join(''), comments };
}
