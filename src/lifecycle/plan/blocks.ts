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

interface Line {
  start: number;
  next: number;
  text: string;
}
function lines(text: string): Line[] {
  const out: Line[] = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const next = nl === -1 ? text.length : nl + 1;
    out.push({ start: pos, next, text: text.slice(pos, nl === -1 ? text.length : nl).replace(/\r$/, '') });
    pos = next;
  }
  return out;
}

export function findBlock(text: string, path: string, marker: string): FoundBlock | null {
  const { begin, end } = styleOf(path, marker);
  const all = lines(text);
  const begins = all.flatMap((l, i) => (l.text.trimEnd() === begin ? [i] : []));
  const ends = all.flatMap((l, i) => (l.text.trimEnd() === end ? [i] : []));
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
  const terminated = text.endsWith('\n') ? text : text + eol;
  return terminated + eol + rendered;
}
