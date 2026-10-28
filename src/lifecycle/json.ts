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

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Dotted path of the first forbidden object key anywhere in a parsed JSON value, or null. Plan, journal and manifest
// files are refused with such a key: an own "__proto__" would become a prototype the moment code copies it.
export function findPoisonedKey(value: unknown, at: string[] = []): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const r = findPoisonedKey(value[i], [...at, String(i)]);
      if (r) return r;
    }
  } else if (value !== null && typeof value === 'object') {
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) return [...at, k].join('.');
      const r = findPoisonedKey((value as Record<string, unknown>)[k], [...at, k]);
      if (r) return r;
    }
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

// Deeper than any settings or package file; a deeper one is refused rather than walked.
const MAX_JSON_DEPTH = 256;

class UnreadableJson extends Error {
  constructor(readonly reason: 'duplicate-key' | 'too-deep') {
    super(reason);
  }
}

/**
 * `text` read as written. `not-json` when JSON.parse refuses it; `duplicate-key` when an object repeats a key
 * (JSON.parse keeps the last copy, other parsers the first, so two readers can see different documents);
 * `too-deep` past MAX_JSON_DEPTH levels.
 */
export function readJsonSource(text: string): { ok: true; tree: JsonNode } | { ok: false; reason: 'not-json' | 'duplicate-key' | 'too-deep' } {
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
  const value = (depth: number): JsonNode => {
    if (depth > MAX_JSON_DEPTH) throw new UnreadableJson('too-deep');
    space();
    const c = text[i];
    if (c === '{') {
      i++;
      space();
      const members: [string, JsonNode][] = [];
      const seen = new Set<string>();
      if (text[i] === '}') {
        i++;
        return { kind: 'object', members };
      }
      for (;;) {
        space();
        const key = string();
        if (seen.has(key)) throw new UnreadableJson('duplicate-key');
        seen.add(key);
        space();
        i++; // ':'
        members.push([key, value(depth + 1)]);
        space();
        if (text[i++] === '}') return { kind: 'object', members }; // else ','
      }
    }
    if (c === '[') {
      i++;
      space();
      const items: JsonNode[] = [];
      if (text[i] === ']') {
        i++;
        return { kind: 'array', items };
      }
      for (;;) {
        items.push(value(depth + 1));
        space();
        if (text[i++] === ']') return { kind: 'array', items }; // else ','
      }
    }
    if (c === '"') return { kind: 'string', value: string() };
    if (c === 't' || c === 'f' || c === 'n') {
      const word = c === 't' ? 'true' : c === 'f' ? 'false' : 'null';
      i += word.length;
      return { kind: 'literal', value: word === 'null' ? null : word === 'true' };
    }
    const start = i;
    while (i < text.length && '-+.eE0123456789'.includes(text[i]!)) i++;
    return { kind: 'number', lexeme: text.slice(start, i) };
  };
  try {
    return { ok: true, tree: value(0) };
  } catch (e) {
    if (e instanceof UnreadableJson) return { ok: false, reason: e.reason };
    throw e;
  }
}
