// Where each value of a JSON text starts, and the line and column of an offset: moved unchanged from the web copy
// rules (src/adapters/web/source/copy.ts), so the iOS copy rules read String Catalogs the same way.

/**
 * Where each value of a catalog starts in its text (PR #16 round 13, row 1): one pass of a JSON reader of our own, with
 * a stack of its own, no recursion. Each object keeps its members by key, a key given twice keeping its last value, as
 * JSON.parse does; each array its items in order. The text is one JSON.parse has accepted, so the reader only walks it;
 * anything it can't read is an error, never a guessed place. Linear in the text.
 */
export type Located =
  | { kind: 'string' | 'other'; at: number }
  | { kind: 'array'; at: number; items: Located[] }
  // `keys`: where each member's key starts, its opening quote (review codex-1, V16), beside `members`' values
  | { kind: 'object'; at: number; members: Map<string, Located>; keys: Map<string, number> };
export function locate(text: string): Located {
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`couldn't read the catalog at offset ${i}: ${what}`);
  };
  const space = () => {
    for (let c = text.charCodeAt(i); c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d; c = text.charCodeAt(++i));
  };
  // one past a string's closing quote, from its opening one
  const stringEnd = (from: number) => {
    for (let j = from + 1; j < text.length; j++) {
      const c = text.charCodeAt(j);
      if (c === 0x22) return j + 1;
      if (c === 0x5c) j++;
    }
    return fail('an unclosed string');
  };
  const frames: { node: Extract<Located, { kind: 'array' | 'object' }>; key: string | null; keyAt: number }[] = [];
  let root: Located | null = null;
  const place = (value: Located) => {
    const top = frames[frames.length - 1];
    if (top === undefined) root = value;
    else if (top.node.kind === 'array') top.node.items.push(value);
    else {
      top.node.members.set(top.key!, value); // a key given twice: its last value, as JSON.parse keeps
      top.node.keys.set(top.key!, top.keyAt); // and its last key
      top.key = null;
    }
  };
  let expect: 'value' | 'key' | 'after' = 'value';
  for (;;) {
    space();
    const c = text[i];
    if (expect === 'value') {
      if (c === '{' || c === '[') {
        const node: Extract<Located, { kind: 'array' | 'object' }> = c === '{' ? { kind: 'object', at: i, members: new Map(), keys: new Map() } : { kind: 'array', at: i, items: [] };
        place(node);
        frames.push({ node, key: null, keyAt: -1 });
        i++;
        space();
        if (text[i] === (c === '{' ? '}' : ']')) {
          i++;
          frames.pop();
          expect = 'after';
        } else expect = c === '{' ? 'key' : 'value';
      } else if (c === '"') {
        place({ kind: 'string', at: i });
        i = stringEnd(i);
        expect = 'after';
      } else if (c !== undefined && /[-0-9tfn]/.test(c)) {
        // a number, true, false or null: it runs to whitespace, a comma or a closing bracket
        const at = i;
        for (let d = text.charCodeAt(i); i < text.length && d !== 0x20 && d !== 0x09 && d !== 0x0a && d !== 0x0d && d !== 0x2c && d !== 0x5d && d !== 0x7d; d = text.charCodeAt(++i));
        place({ kind: 'other', at });
        expect = 'after';
      } else fail('no value');
    } else if (expect === 'key') {
      if (c !== '"') fail('no key');
      const end = stringEnd(i);
      frames[frames.length - 1]!.key = JSON.parse(text.slice(i, end)) as string;
      frames[frames.length - 1]!.keyAt = i;
      i = end;
      space();
      if (text[i] !== ':') fail('no colon');
      i++;
      expect = 'value';
    } else {
      const top = frames[frames.length - 1];
      if (top === undefined) {
        if (i < text.length) fail('text after the value');
        return root!;
      }
      if (c === ',') {
        i++;
        expect = top.node.kind === 'object' ? 'key' : 'value';
      } else if (c === (top.node.kind === 'object' ? '}' : ']')) {
        i++;
        frames.pop();
      } else fail('no comma');
    }
  }
}

/** The 1-based line and column (in UTF-16 code units) of each offset: CRLF, CR and LF are each one line break. */
export function positions(text: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(m.index + m[0].length);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - starts[lo]! + 1 };
  };
}
