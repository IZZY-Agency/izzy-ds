// Indented canonical JSON: keys sorted by code point recursively, 2-space indent, trailing newline.
// (Plan 2's canonicalJson is the compact form.)
function cmp(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    // null prototype: an own "__proto__" key is a plain property here, so it is hashed and printed like any other
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(value).sort(cmp)) {
      Object.defineProperty(out, k, { value: sortKeys((value as Record<string, unknown>)[k]), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

// The deepest nesting a plan, journal, manifest or other repository JSON value may have (the depth the kit's JSON readers allow elsewhere).
export const MAX_JSON_DEPTH = 256;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The first problem with a parsed JSON value from the repository, as `<dotted path>: <message>`, or null: a forbidden
 * key (`__proto__`, `constructor`, `prototype`), or nesting deeper than
 * MAX_JSON_DEPTH. One iterative walk, each node visited once with a link to its parent (Codex review A1-11: the recursive
 * findPoisonedKey walk copied the ancestor path at every level, quadratic, and overflowed the stack on a deep value before any check).
 */
export function jsonValueProblem(value: unknown): string | null {
  interface Node { value: unknown; key: string | null; parent: Node | null; depth: number }
  const pathOf = (n: Node, last?: string): string => {
    const parts: string[] = last === undefined ? [] : [last];
    for (let at: Node | null = n; at !== null && at.key !== null; at = at.parent) parts.push(at.key);
    parts.reverse();
    return parts.length > 12 ? `${parts.slice(0, 12).join('.')}.…` : parts.join('.') || '(root)';
  };
  const stack: Node[] = [{ value, key: null, parent: null, depth: 0 }];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.value === null || typeof n.value !== 'object') continue;
    if (n.depth >= MAX_JSON_DEPTH) return `${pathOf(n)}: nested deeper than ${MAX_JSON_DEPTH} levels`;
    const children: Node[] = [];
    if (Array.isArray(n.value)) {
      for (let i = 0; i < n.value.length; i++) children.push({ value: n.value[i], key: String(i), parent: n, depth: n.depth + 1 });
    } else {
      for (const k of Object.keys(n.value)) {
        if (FORBIDDEN_KEYS.has(k)) return `${pathOf(n, k)}: forbidden key`;
        children.push({ value: (n.value as Record<string, unknown>)[k], key: k, parent: n, depth: n.depth + 1 });
      }
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!); // first child on top: source order
  }
  return null;
}

/**
 * A JSON value as its text spells it: object members in source order (Object.keys would move integer-like keys
 * first), numbers as their source lexeme (`1.0`, `1e400` and a long integer stay distinct; JSON.parse's reviver
 * `context.source` gives the same text), strings decoded.
 */
export type JsonNode =
  | { kind: 'object'; members: [string, JsonNode][] }
  | { kind: 'array'; items: JsonNode[] }
  | { kind: 'number'; lexeme: string }
  | { kind: 'string'; value: string }
  | { kind: 'literal'; value: boolean | null };

/**
 * A JsonNode with where it sits in the text: `start` is its first character and `end` the one after its last (an
 * object or array from its bracket to the one closing it); a member starts at its key's opening quote. Surgical edits
 * (applyReversal) cut the text at these offsets and keep every other byte.
 */
export type JsonSpan = { start: number; end: number } & (
  | { kind: 'object'; members: { key: string; start: number; value: JsonSpan }[] }
  | { kind: 'array'; items: JsonSpan[] }
  | { kind: 'number'; lexeme: string }
  | { kind: 'string'; value: string }
  | { kind: 'literal'; value: boolean | null }
);

// MAX_JSON_DEPTH (above) is deeper than any settings or package file; a deeper text is refused rather than walked.
// Every value counts as a level, the top one included, so 256 is the most a text may nest.

// no parameter property: the lock test's child runs this file through Node's type stripping, which can't erase one
class UnreadableJson extends Error {
  readonly reason: 'duplicate-key' | 'too-deep';
  constructor(reason: 'duplicate-key' | 'too-deep') {
    super(reason);
    this.reason = reason;
  }
}

type JsonRead<T> = { ok: true; tree: T } | { ok: false; reason: 'not-json' | 'duplicate-key' | 'too-deep' };

/**
 * `text` read as written, with each value's place in it. `not-json` when JSON.parse refuses it; `duplicate-key` when
 * an object repeats a key (JSON.parse keeps the last copy, other parsers the first, so two readers can see different
 * documents); `too-deep` past MAX_JSON_DEPTH levels.
 */
export function readJsonSpans(text: string): JsonRead<JsonSpan> {
  try {
    JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not-json' };
  }
  // The text is valid JSON from here on, so the scan only has to find where each token ends.
  let i = 0;
  const space = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++;
  };
  const string = (): string => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (depth: number): JsonSpan => {
    if (depth >= MAX_JSON_DEPTH) throw new UnreadableJson('too-deep');
    space();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      space();
      const members: { key: string; start: number; value: JsonSpan }[] = [];
      const seen = new Set<string>();
      if (text[i] === '}') {
        i++;
        return { kind: 'object', start, end: i, members };
      }
      for (;;) {
        space();
        const keyStart = i;
        const key = string();
        if (seen.has(key)) throw new UnreadableJson('duplicate-key');
        seen.add(key);
        space();
        i++; // ':'
        members.push({ key, start: keyStart, value: value(depth + 1) });
        space();
        if (text[i++] === '}') return { kind: 'object', start, end: i, members }; // else ','
      }
    }
    if (c === '[') {
      i++;
      space();
      const items: JsonSpan[] = [];
      if (text[i] === ']') {
        i++;
        return { kind: 'array', start, end: i, items };
      }
      for (;;) {
        items.push(value(depth + 1));
        space();
        if (text[i++] === ']') return { kind: 'array', start, end: i, items }; // else ','
      }
    }
    if (c === '"') {
      const decoded = string();
      return { kind: 'string', start, end: i, value: decoded };
    }
    if (c === 't' || c === 'f' || c === 'n') {
      const word = c === 't' ? 'true' : c === 'f' ? 'false' : 'null';
      i += word.length;
      return { kind: 'literal', start, end: i, value: word === 'null' ? null : word === 'true' };
    }
    while (i < text.length && '-+.eE0123456789'.includes(text[i]!)) i++;
    return { kind: 'number', start, end: i, lexeme: text.slice(start, i) };
  };
  try {
    return { ok: true, tree: value(0) };
  } catch (e) {
    if (e instanceof UnreadableJson) return { ok: false, reason: e.reason };
    throw e;
  }
}

function toNode(s: JsonSpan): JsonNode {
  switch (s.kind) {
    case 'object':
      return { kind: 'object', members: s.members.map((m): [string, JsonNode] => [m.key, toNode(m.value)]) };
    case 'array':
      return { kind: 'array', items: s.items.map(toNode) };
    case 'number':
      return { kind: 'number', lexeme: s.lexeme };
    case 'string':
      return { kind: 'string', value: s.value };
    case 'literal':
      return { kind: 'literal', value: s.value };
  }
}

/**
 * `text` read as written. `not-json` when JSON.parse refuses it; `duplicate-key` when an object repeats a key
 * (JSON.parse keeps the last copy, other parsers the first, so two readers can see different documents);
 * `too-deep` past MAX_JSON_DEPTH levels.
 */
export function readJsonSource(text: string): JsonRead<JsonNode> {
  const read = readJsonSpans(text);
  return read.ok ? { ok: true, tree: toNode(read.tree) } : read;
}

/** True when `a` and `b` are the same document as written: members in the same order, numbers spelled the same. */
export function sameJsonNode(a: JsonNode, b: JsonNode): boolean {
  switch (a.kind) {
    case 'object':
      return (
        b.kind === 'object' &&
        a.members.length === b.members.length &&
        a.members.every(([key, v], i) => key === b.members[i]![0] && sameJsonNode(v, b.members[i]![1]))
      );
    case 'array':
      return b.kind === 'array' && a.items.length === b.items.length && a.items.every((v, i) => sameJsonNode(v, b.items[i]!));
    case 'number':
      return b.kind === 'number' && a.lexeme === b.lexeme;
    case 'string':
      return b.kind === 'string' && a.value === b.value;
    case 'literal':
      return b.kind === 'literal' && a.value === b.value;
  }
}

/**
 * `text` as a lenient JSON reader takes it (npm strips a BOM; JSONC readers such as TypeScript's, VS Code's and the
 * Gemini CLI's drop comments and trailing commas): without a leading U+FEFF, and without comments and trailing commas
 * outside strings. Used only to ask whether a reader would see JSON; never written.
 */
export function lenientJsonText(text: string): string {
  const s = text.startsWith('\uFEFF') ? text.slice(1) : text;
  // comments out, strings kept as they are
  let bare = '';
  for (let i = 0; i < s.length; ) {
    const c = s[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      bare += s.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    } else if (c === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2);
      i = close === -1 ? s.length : close + 2;
      bare += ' ';
    } else {
      bare += c;
      i++;
    }
  }
  // then a ',' with only whitespace before the closing '}' or ']'
  let out = '';
  for (let i = 0; i < bare.length; ) {
    const c = bare[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < bare.length && bare[j] !== '"') j += bare[j] === '\\' ? 2 : 1;
      out += bare.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < bare.length && ' \t\n\r'.includes(bare[j]!)) j++;
      if (bare[j] === '}' || bare[j] === ']') {
        i++;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

/** The leading whitespace of the line holding `pos` (the JSON editors' indent: wire/deps.ts and wire/hooks.ts). */
export function lineIndent(text: string, pos: number): string {
  const from = pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*/.exec(text.slice(from, pos))![0];
}
