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
 * One character reference (`&amp;`, `&#x1F600;`, `&NotEqualTilde;`) as HTML decodes it in an attribute value: htmlparser2's
 * tokenizer, which gives a reference's code points one by one, however many there are.
 */
export const decodeAsHtml = (reference: string): string =>
  spansOf(reference, '"').map((s) => (s.kind === 'data' ? reference.slice(s.from, s.to) : String.fromCodePoint(s.codePoint))).join('');

/**
 * The offset map of an attribute value written as `raw` at file offset `start`, decoded into `decoded`. Built once, in
 * one pass, from the decoding itself: htmlparser2's tokenizer gives where each run of plain text is, and so where the
 * character references between them are (each from its `&` to the next one or the next run); `decode` gives what each
 * reference decodes to, in UTF-16 code units, one, two or more (PR #16 round 8, row 6: `&NotEqualTilde;` is two code
 * points, `&#x1F600;` two code units). `decode` is the parser's own decoding of one reference (Svelte's differs from
 * HTML's); by default HTML's. null when that decoding doesn't give `decoded`: no place in the value can then be trusted.
 */
export function attributeOffsets(raw: string, decoded: string, start: number, decode: (reference: string) => string = decodeAsHtml): OffsetMap | null {
  if (raw === decoded) return { start: (k) => start + k, end: (k) => start + k + 1 };
  // the value wrapped in a quote it doesn't hold, so the tokenizer reads it whole
  const quote = !raw.includes('"') ? '"' : !raw.includes("'") ? "'" : null;
  if (quote === null) return null;
  const decodings = new Map<string, string>(); // each distinct reference's decoding, made once
  const decodeOnce = (reference: string) => {
    let hit = decodings.get(reference);
    if (hit === undefined) decodings.set(reference, (hit = decode(reference)));
    return hit;
  };
  const startOf = new Int32Array(decoded.length + 1);
  const endOf = new Int32Array(decoded.length + 1);
  let at = 0; // the next raw offset the decoding reaches
  let k = 0; // the next decoded offset
  let decodedSince = false; // whether the tokenizer decoded a reference since the last run of plain text
  const text = (from: number, to: number): boolean => {
    for (let i = from; i < to; i++, k++) {
      if (k >= decoded.length || decoded.charCodeAt(k) !== raw.charCodeAt(i)) return false;
      startOf[k] = i;
      endOf[k] = i + 1;
    }
    return true;
  };
  // the references between `at` and `to`: each starts at an `&`, and runs to the next one or to `to`
  const references = (to: number): boolean => {
    if (!decodedSince) return at === to;
    if (raw[at] !== '&') return false;
    for (let from = at; from < to; ) {
      let end = from + 1;
      while (end < to && raw[end] !== '&') end++;
      const units = decodeOnce(raw.slice(from, end));
      for (let u = 0; u < units.length; u++, k++) {
        if (k >= decoded.length || decoded.charCodeAt(k) !== units.charCodeAt(u)) return false;
        startOf[k] = from;
        endOf[k] = end;
      }
      from = end;
    }
    decodedSince = false;
    at = to;
    return true;
  };
  for (const span of spansOf(raw, quote)) {
    if (span.kind === 'reference') {
      decodedSince = true;
      continue;
    }
    if (!references(span.from) || !text(span.from, span.to)) return null;
    at = span.to;
  }
  if (!references(raw.length) || k !== decoded.length) return null;
  startOf[k] = raw.length;
  return { start: (i) => start + startOf[i]!, end: (i) => start + endOf[i]! };
}
