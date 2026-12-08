import { sha256 } from '../../core/safe-fs.js';

export interface CommentStyle {
  open: string;
  close: string;
}

const HASH: CommentStyle = { open: '# ', close: '' };
const SLASH: CommentStyle = { open: '// ', close: '' };
const HTML: CommentStyle = { open: '<!-- ', close: ' -->' };

export function commentStyleFor(path: string): CommentStyle | null {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (base === 'CODEOWNERS' || base === '.gitignore') return HASH;
  const dot = base.lastIndexOf('.');
  const ext = dot === -1 ? '' : base.slice(dot + 1).toLowerCase();
  if (ext === 'md') return HTML;
  if (['yml', 'yaml', 'toml', 'properties'].includes(ext)) return HASH;
  if (['swift', 'kt', 'kts', 'gradle'].includes(ext)) return SLASH;
  return null;
}

export class BlockError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'BlockError';
    this.path = path;
  }
}

export interface FoundBlock {
  start: number; // offset of the begin line
  end: number; // offset just after the end line (and its line break)
  content: string; // between the marker lines, LF-normalised
}

const MARKER = /^[a-z][a-z0-9-]*$/;

function styleOf(path: string, marker: string): { begin: string; end: string } {
  if (!MARKER.test(marker)) throw new BlockError(path, `invalid marker "${marker}" (must match ${MARKER.source})`);
  const style = commentStyleFor(path);
  if (!style) throw new BlockError(path, 'this file kind has no comment syntax for a managed block');
  return {
    begin: `${style.open}izzy-ds:begin ${marker}${style.close}`,
    end: `${style.open}izzy-ds:end ${marker}${style.close}`,
  };
}

// A block's text as findBlock reads it back: LF line ends, no final line break (upsertBlock's rendering).
export const asFound = (block: string) => block.replace(/\r\n/g, '\n').replace(/\n$/, '');

// C0 controls except LF and TAB, DEL, C1 controls and bidi controls: never allowed in block text.
// eslint-disable-next-line no-control-regex
export const UNSAFE_BLOCK_CHAR = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
export const MARKER_PATTERN = MARKER;
// Returns a description of the problem with block text, or null. CRLF counts as LF.
// With a markdown `path`, text that leaves a fenced code block open is a problem too: the end marker would land
// inside the fence and the block could never be found again.
export function blockTextProblem(block: string, path?: string): string | null {
  const text = block.replace(/\r\n/g, '\n');
  const m = UNSAFE_BLOCK_CHAR.exec(text);
  if (m) return `block text contains the control or bidi character U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
  if (path !== undefined && hasFences(path) && scan(text, true).unclosed) return 'block text leaves a fenced code block open';
  return null;
}

interface Line {
  start: number;
  next: number;
  text: string;
  fenced: boolean; // inside (or opening/closing) a fenced code block
}
// CommonMark fences: up to 3 spaces of indent, 3+ backticks (no backtick in the info string) or tildes; the closing
// fence uses the same character, is at least as long and carries nothing but whitespace.
function scan(text: string, fences: boolean): { lines: Line[]; unclosed: boolean } {
  const out: Line[] = [];
  let open: { ch: string; len: number } | null = null;
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const next = nl === -1 ? text.length : nl + 1;
    const lineText = text.slice(pos, nl === -1 ? text.length : nl).replace(/\r$/, '');
    let fenced = open !== null;
    if (fences) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lineText);
      if (open) {
        if (m && m[1]![0] === open.ch && m[1]!.length >= open.len && m[2]!.trim() === '') open = null;
      } else if (m && !(m[1]![0] === '`' && m[2]!.includes('`'))) {
        open = { ch: m[1]![0]!, len: m[1]!.length };
        fenced = true;
      }
    }
    out.push({ start: pos, next, text: lineText, fenced });
    pos = next;
  }
  return { lines: out, unclosed: open !== null };
}
const hasFences = (path: string): boolean => commentStyleFor(path) === HTML;

export function findBlock(text: string, path: string, marker: string): FoundBlock | null {
  const { begin, end } = styleOf(path, marker);
  const all = scan(text, hasFences(path)).lines;
  const begins = all.flatMap((l, i) => (!l.fenced && l.text.trimEnd() === begin ? [i] : []));
  const ends = all.flatMap((l, i) => (!l.fenced && l.text.trimEnd() === end ? [i] : []));
  if (begins.length === 0 && ends.length === 0) return null;
  if (begins.length > 1) throw new BlockError(path, `more than one "${begin}" line`);
  if (ends.length > 1) throw new BlockError(path, `more than one "${end}" line`);
  if (begins.length === 0) throw new BlockError(path, `"${end}" without a begin marker`);
  if (ends.length === 0) throw new BlockError(path, `"${begin}" without an end marker`);
  const b = begins[0]!;
  const e = ends[0]!;
  if (e < b) throw new BlockError(path, 'end marker comes before the begin marker');
  return { start: all[b]!.start, end: all[e]!.next, content: all.slice(b + 1, e).map((l) => l.text).join('\n') };
}

export function blockDigest(content: string): string {
  return sha256(content.replace(/\r\n/g, '\n'));
}

export function upsertBlock(text: string, path: string, marker: string, block: string): string {
  const { begin, end } = styleOf(path, marker);
  const found = findBlock(text, path, marker);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';

  if (block === '') {
    if (!found) return text;
    let head = text.slice(0, found.start);
    let tail = text.slice(found.end);
    // drop the blank line the insert added
    if (head.endsWith(`${eol}${eol}`) && (tail === '' || tail.startsWith(eol))) head = head.slice(0, -eol.length);
    else if (head === '' && tail.startsWith(eol)) tail = tail.slice(eol.length);
    return head + tail;
  }

  const problem = blockTextProblem(block, path);
  if (problem) throw new BlockError(path, problem);
  const body = block.replace(/\r\n/g, '\n').replace(/\n$/, '');
  const bodyLines = body.split('\n');
  for (const l of bodyLines) {
    const t = l.trimEnd();
    if (t === begin || t === end) throw new BlockError(path, `the block contains its own marker line "${t}"`);
  }
  const rendered = [begin, ...bodyLines, end].join(eol) + eol;

  if (found) {
    return text.slice(0, found.start) + rendered + text.slice(found.end);
  }
  if (text === '') return rendered;
  if (scan(text, hasFences(path)).unclosed) throw new BlockError(path, 'the file ends inside an unclosed fenced code block; close it first');
  const terminated = text.endsWith('\n') ? text : text + eol;
  return terminated + eol + rendered;
}
