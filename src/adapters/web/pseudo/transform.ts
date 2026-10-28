export const OPEN = '⟦';
export const CLOSE = '⟧';

const LOWER = 'åƀçðéƒĝĥîĵķļɱñöþǫŕšţûṽŵẋýž';
const UPPER = 'ÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ';
const MAP = new Map<string, string>();
for (let i = 0; i < 26; i++) {
  MAP.set(String.fromCharCode(97 + i), [...LOWER][i]!);
  MAP.set(String.fromCharCode(65 + i), [...UPPER][i]!);
}

const TAG = /^<\/?[A-Za-z][^>]*>/;
const ENTITY = /^&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/;
const PRINTF = /^(?:%%|%(?:\d+\$)?[sdif@])/;
const BRANCH_TYPES = new Set(['plural', 'select', 'selectordinal']);

/** End (exclusive) of the ICU quoted span starting at `i` (`'{'`, `'}'`, `'…'`, or `''`), or -1 when none starts there. */
function quotedEnd(s: string, i: number): number {
  if (s[i] !== "'") return -1;
  if (s[i + 1] === "'") return i + 2;
  if (s[i + 1] !== '{' && s[i + 1] !== '}') return -1;
  const end = s.indexOf("'", i + 2);
  return end === -1 ? s.length : end + 1;
}

/** Index of the `}` that closes the `{` at `start`, or -1. Quoted braces don't count. */
function closing(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const q = quotedEnd(s, i);
    if (q !== -1) {
      i = q - 1;
      continue;
    }
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Transforms `s`, appending each transformed translatable character to `seq` and counting every translatable code point. */
function run(s: string, seq: string[], count: { n: number }, hash = false): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const q = quotedEnd(s, i);
    if (q !== -1) {
      out += s.slice(i, q);
      i = q;
      continue;
    }
    if (rest.startsWith('{{')) {
      const end = s.indexOf('}}', i + 2);
      if (end !== -1) {
        out += s.slice(i, end + 2);
        i = end + 2;
        continue;
      }
    }
    if (s[i] === '{') {
      const end = closing(s, i);
      if (end !== -1) {
        out += icu(s.slice(i + 1, end), seq, count);
        i = end + 1;
        continue;
      }
    }
    if (hash && s[i] === '#') {
      out += '#';
      i++;
      continue;
    }
    const m = (s[i] === '<' && TAG.exec(rest)) || (s[i] === '&' && ENTITY.exec(rest)) || (s[i] === '%' && PRINTF.exec(rest));
    if (m) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    const mapped = MAP.get(ch) ?? ch;
    out += mapped;
    count.n++;
    if (/\p{L}/u.test(mapped)) seq.push(mapped);
    i += ch.length;
  }
  return out;
}

/** The inside of an ICU `{...}` argument; returns it with braces. */
function icu(inner: string, seq: string[], count: { n: number }): string {
  const c1 = inner.indexOf(',');
  const c2 = c1 === -1 ? -1 : inner.indexOf(',', c1 + 1);
  const type = c1 === -1 ? '' : inner.slice(c1 + 1, c2 === -1 ? undefined : c2).trim();
  if (c2 === -1 || !BRANCH_TYPES.has(type)) return `{${inner}}`;
  let out = `{${inner.slice(0, c2 + 1)}`;
  let i = c2 + 1;
  while (i < inner.length) {
    if (inner[i] === '{') {
      const end = closing(inner, i);
      if (end === -1) return `{${inner}}`;
      out += `{${run(inner.slice(i + 1, end), seq, count, type !== 'select')}}`;
      i = end + 1;
    } else {
      out += inner[i];
      i++;
    }
  }
  return `${out}}`;
}

export function pseudoString(s: string): string {
  if (s === '') return '';
  const seq: string[] = [];
  const count = { n: 0 };
  const body = run(s, seq, count);
  const k = Math.ceil(0.4 * count.n);
  let pad = '';
  if (k > 0) {
    pad = ' ';
    for (let j = 0; j < k - 1 && seq.length > 0; j++) pad += seq[j % seq.length];
  }
  return OPEN + body + pad + CLOSE;
}
