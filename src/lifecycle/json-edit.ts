// Surgical edits of JSON text (moved from wire/deps.ts for example finding 3, so the plan's platform patch can use them
// without importing the wire): only the inserted or replaced member changes, every other byte stays (indent, line
// endings, number spellings such as 1.0 or 1e3, the order of integer-like keys).
import { lineIndent, type JsonSpan } from './json.js';

export type ObjectSpan = Extract<JsonSpan, { kind: 'object' }>;
type Member = ObjectSpan['members'][number];

// The end of the key's string literal: the one after its closing quote.
function keyEnd(text: string, m: Member): number {
  let i = m.start + 1;
  while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

// The whitespace right before a member (after the `{` or the comma that precedes it).
export function leadOf(text: string, m: Member): string {
  let i = m.start;
  while (i > 0 && ' \t\r\n'.includes(text[i - 1]!)) i--;
  return text.slice(i, m.start);
}

// Everything after the last line break in `ws`: the indent of the line it leads onto.
export const indentOf = (ws: string) => ws.slice(ws.lastIndexOf('\n') + 1);

export interface Style {
  eol: string;
  unit: string; // one level of indent
  colon: string; // `: ` or `:`
  multiline: boolean;
  pad: string; // the space just inside a one-line object's braces: `{ "a": 1 }` or `{"a":1}`
}

export function styleOf(text: string, root: ObjectSpan): Style {
  const first = root.members[0];
  return {
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    unit: first !== undefined && indentOf(leadOf(text, first)) !== '' ? indentOf(leadOf(text, first)) : '  ',
    colon: first === undefined || /:[ \t\r\n]/.test(text.slice(keyEnd(text, first), first.value.start)) ? ': ' : ':',
    // an object written on one line gets its new members on that line; whether it is is read from the object itself,
    // so the file's trailing newline doesn't count
    multiline: text.slice(root.start, root.end).includes('\n'),
    pad: first !== undefined && text.slice(root.start + 1, first.start) === '' ? '' : first === undefined && root.end - root.start === 2 ? '' : ' ',
  };
}

// `{ "key": <value> }` as the file lays objects out, for an object whose line starts with `indent`.
export function objectText(style: Style, indent: string, members: [string, string][]): string {
  const body = members.map(([k, v]) => `${JSON.stringify(k)}${style.colon}${v}`);
  if (!style.multiline) return `{${style.pad}${body.join(style.colon === ': ' ? ', ' : ',')}${style.pad}}`;
  const inner = indent + style.unit;
  return `{${style.eol}${body.map((b) => inner + b).join(`,${style.eol}`)}${style.eol}${indent}}`;
}

// `text` with `"key": valueText` added to `obj` before member `index` (the end when `index` is the member count).
// In an empty object the member goes right after the `{` and the object's own inside stays after it, so a reversal
// that keeps a container's inside (json-unset with `created`, as json-hook-strip does) gives back exactly `{}`,
// `{ }` or `{\n  }`: the new member is on its own line when that inside holds a line break, else on the brace's line.
export function addMember(text: string, obj: ObjectSpan, key: string, valueText: (indent: string) => string, style: Style, index: number): string {
  if (obj.members.length === 0) {
    const inside = text.slice(obj.start + 1, obj.end - 1);
    const indent = inside.includes('\n') ? indentOf(inside) + style.unit : lineIndent(text, obj.start);
    const lead = inside.includes('\n') ? style.eol + indent : inside;
    return text.slice(0, obj.start + 1) + lead + `${JSON.stringify(key)}${style.colon}${valueText(indent)}` + inside + text.slice(obj.end - 1);
  }
  const at = obj.members[index];
  const lead = leadOf(text, at ?? obj.members[obj.members.length - 1]!);
  const member = `${JSON.stringify(key)}${style.colon}${valueText(indentOf(lead))}`;
  return at === undefined ? text.slice(0, obj.members[obj.members.length - 1]!.value.end) + `,${lead}${member}` + text.slice(obj.members[obj.members.length - 1]!.value.end) : text.slice(0, at.start) + `${member},${lead}` + text.slice(at.start);
}
