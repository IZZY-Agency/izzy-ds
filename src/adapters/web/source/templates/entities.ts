// Where a decoded attribute value's characters are written in the file (PR #16 round 7, rows 3 and 8). A parser hands
// over an attribute's value with its character references decoded (`&quot;` as `"`), so an offset in the value isn't an
// offset in the file once a reference precedes it.
import { Tokenizer, type TokenizerCallbacks } from 'htmlparser2';

/** The file offsets of a decoded value's characters: where each starts, and where it ends (after its reference). */
export interface OffsetMap {
  start(k: number): number;
  end(k: number): number;
}

type Span = { kind: 'data'; from: number; to: number } | { kind: 'reference'; codePoint: number };

// The tokenizer's events for one attribute value, `raw`, wrapped as `<i a="raw">`: its data runs (offsets in `raw`), and
// each character reference it decodes, as a code point.
function spansOf(raw: string, quote: string): Span[] {
  const prefix = `<i a=${quote}`.length;
  const spans: Span[] = [];
  const none = () => {};
  const callbacks: TokenizerCallbacks = {
    onattribdata(start, end) {
      spans.push({ kind: 'data', from: start - prefix, to: end - prefix });
    },
    onattribentity(codePoint) {
      spans.push({ kind: 'reference', codePoint });
    },
    onattribend: none, onattribname: none, oncdata: none, onclosetag: none, oncomment: none, ondeclaration: none, onend: none, onopentagend: none,
    onopentagname: none, onprocessinginstruction: none, onselfclosingtag: none, ontext: none, ontextentity: none,
  };
  const tokenizer = new Tokenizer({ decodeEntities: true, xmlMode: false }, callbacks);
  tokenizer.write(`<i a=${quote}${raw}${quote}>`);
  tokenizer.end();
  return spans;
}

/**
 * The offset map of an attribute value written as `raw` at file offset `start`, decoded into `decoded`. Built once, in
 * one pass, from the decoding itself (htmlparser2's tokenizer, as HTML decodes an attribute value): each reference's raw
 * span (from its `&` to the next data run or reference) and the text it decodes to. null when that decoding doesn't give
 * `decoded` (the parser that gave it decodes otherwise), or a span can't be told apart (a reference that gives two code
 * points): no place in the value can then be trusted.
 */
export function attributeOffsets(raw: string, decoded: string, start: number): OffsetMap | null {
  if (raw === decoded) return { start: (k) => start + k, end: (k) => start + k + 1 };
  const quote = !raw.includes('"') ? '"' : !raw.includes("'") ? "'" : null;
  if (quote === null) return null;
  const startOf = new Int32Array(decoded.length + 1);
  const endOf = new Int32Array(decoded.length + 1);
  let at = 0; // the next raw offset the decoding reaches
  let k = 0; // the next decoded offset
  let pending: number[] = []; // the references decoded since the last data run
  const text = (from: number, to: number): boolean => {
    for (let i = from; i < to; i++, k++) {
      if (decoded.charCodeAt(k) !== raw.charCodeAt(i) || k >= decoded.length) return false;
      startOf[k] = i;
      endOf[k] = i + 1;
    }
    return true;
  };
  // the references between `at` and `to`: each starts at an `&`, and runs to the next one or to `to`
  const references = (to: number): boolean => {
    if (pending.length === 0) return at === to;
    const amps: number[] = [];
    for (let i = at; i < to; i++) if (raw[i] === '&') amps.push(i);
    if (amps.length !== pending.length || amps[0] !== at) return false;
    for (let r = 0; r < amps.length; r++) {
      const from = amps[r]!;
      const end = amps[r + 1] ?? to;
      const units = String.fromCodePoint(pending[r]!);
      for (let u = 0; u < units.length; u++, k++) {
        if (decoded.charCodeAt(k) !== units.charCodeAt(u) || k >= decoded.length) return false;
        startOf[k] = from;
        endOf[k] = end;
      }
    }
    pending = [];
    at = to;
    return true;
  };
  for (const span of spansOf(raw, quote)) {
    if (span.kind === 'reference') {
      pending.push(span.codePoint);
      continue;
    }
    if (!references(span.from) || !text(span.from, span.to)) return null;
    at = span.to;
  }
  if (!references(raw.length) || k !== decoded.length) return null;
  startOf[k] = raw.length;
  return { start: (i) => start + startOf[i]!, end: (i) => start + endOf[i]! };
}
