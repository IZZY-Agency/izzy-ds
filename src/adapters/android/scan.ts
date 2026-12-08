// Adoption scan for an existing Android project (Plan 6 Task 10). Read-only: it reports what the files hold.
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { expandRepoGlobs } from '../../core/glob.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { lineAt, lineStartsOf, splitKotlin } from './kotlin-text.js';
import { M3_COLOR_ROLES } from './m3-roles.js';

const GLOBS = [
  '**/*.kt',
  '**/res/values*/*.xml',
  '**/detekt-baseline*.xml',
  '**/config/baseline.xml', // detekt's documented baseline path
  '**/lint-baseline.xml',
  '**/detekt.yml',
  '**/lint.xml',
  '**/res/layout*/*.xml',
];
const EXCLUDE = ['build/**', '.gradle/**', '.izzy-ds/**', '**/build/**'];
const SUPERSEDED = 'Superseded: izzy-ds runs these tools without baselines, so adopt records the same findings in .izzy-ds/baseline.json';
const VIEWS_UNSUPPORTED = 'Android Views (XML layouts): only Lint HardcodedText applies; izzy-ds token rules cover Compose';

const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
const hex2 = (n: number): string => n.toString(16).padStart(2, '0');

/** ARGB hex digits (8) to CSS hex: opaque -> '#rrggbb', otherwise '#rrggbbaa'. */
function argbToCss(argb: string): string {
  const a = argb.slice(0, 2).toLowerCase();
  const rgb = argb.slice(2).toLowerCase();
  return a === 'ff' ? `#${rgb}` : `#${rgb}${a}`;
}

/** An Android colour resource value (#RGB, #ARGB, #RRGGBB, #AARRGGBB) to CSS hex, or null for anything else. */
function xmlColorToCss(text: string): string | null {
  const m = /^#([0-9a-fA-F]{3,8})$/.exec(text.trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  switch (h.length) {
    case 3:
      return `#${[...h].map((c) => c + c).join('')}`;
    case 4:
      return argbToCss([...h].map((c) => c + c).join(''));
    case 6:
      return `#${h}`;
    case 8:
      return argbToCss(h);
    default:
      return null;
  }
}

type Scanned = { values: ImportedValue[]; unsupported: string[] };

const UNIT_REASON: Record<string, string> = {
  px: 'px is density-dependent',
  mm: 'mm is a physical unit',
  in: 'in is a physical unit',
  pt: 'pt is a physical unit',
};

// preserveOrder keeps each element with its attributes (':@') and, with captureMetaData, its start offset; comments are dropped
const RES_PARSER = new XMLParser({
  preserveOrder: true,
  captureMetaData: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
});
const META = XMLParser.getMetaDataSymbol();
type XmlNode = Record<string, unknown>;

const childrenOf = (node: XmlNode, tag: string): XmlNode[] => (Array.isArray(node[tag]) ? (node[tag] as XmlNode[]) : []);
const tagOf = (node: XmlNode): string | undefined => Object.keys(node).find((k) => k !== ':@' && k !== '#text');
const attrsOf = (node: XmlNode): Record<string, string> => (node[':@'] ?? {}) as Record<string, string>;
const startOf = (node: XmlNode): number => ((node as Record<symbol, { startIndex?: number } | undefined>)[META as symbol]?.startIndex ?? 0);

/** The element's text, or null when it holds a child element (not a plain value). */
function textOf(children: XmlNode[]): string | null {
  let text = '';
  for (const c of children) {
    if (typeof c['#text'] !== 'string') return null;
    text += c['#text'];
  }
  return text.trim();
}

const REFERENCE = 'a reference to another resource, not a value';
const DARK = (where: string): string => `dark appearance (${where}): the adoption proposal can't carry a value's appearance yet`;

/** Why a value in a qualified `values-*` folder is not imported, or null for the base `values` folder. */
function qualifierReason(file: string): string | null {
  const dir = /(?:^|\/)(values[^/]*)\/[^/]+$/.exec(file)![1]!;
  if (dir === 'values') return null;
  if (dir === 'values-night') return DARK(dir);
  return `qualifier ${dir.slice('values-'.length)} (${dir}): the adoption proposal can't carry qualified alternates`;
}

/** A colour or dimension value: the imported value, or the reason it is not imported. */
function readResource(type: 'color' | 'dimen', raw: string): { value: string } | { reason: string } {
  if (raw.startsWith('@') || raw.startsWith('?')) return { reason: REFERENCE };
  if (type === 'color') {
    const value = xmlColorToCss(raw);
    return value === null ? { reason: 'not a #RGB, #ARGB, #RRGGBB or #AARRGGBB colour' } : { value };
  }
  const m = /^(-?(?:\d+(?:\.\d+)?|\.\d+))([a-z]+)$/.exec(raw);
  if (!m) return { reason: 'not a dp, dip or sp dimension' };
  const unit = m[2]!;
  if (unit === 'dp' || unit === 'dip' || unit === 'sp') return { value: `${Number(m[1]) || 0}px` };
  return { reason: UNIT_REASON[unit] ?? `${unit} is not a dp/sp unit` };
}

/** Colour and dimension resources of a `res/values*` file, read by element (`<color>`, `<dimen>`, `<item type=…>`). */
function scanValuesXml(file: string, src: string): Scanned {
  const valid = XMLValidator.validate(src);
  if (valid !== true) return { values: [], unsupported: [`${file}:${valid.err.line} not well-formed XML (${valid.err.msg}); nothing in it read`] };
  const starts = lineStartsOf(src);
  const values: ImportedValue[] = [];
  const unsupported: string[] = [];
  const alternate = qualifierReason(file);
  const root = (RES_PARSER.parse(src) as XmlNode[]).find((n) => tagOf(n) === 'resources');
  for (const node of root === undefined ? [] : childrenOf(root, 'resources')) {
    const tag = tagOf(node);
    const attrs = attrsOf(node);
    const type = tag === 'item' ? attrs['type'] : tag;
    if (type !== 'color' && type !== 'dimen') continue;
    const line = lineAt(starts, startOf(node));
    const raw = textOf(childrenOf(node, tag!));
    const name = attrs['name'];
    if (name === undefined || name === '') {
      unsupported.push(`${file}:${line} <${tag}> without a name; not imported`);
      continue;
    }
    const read = alternate !== null ? { reason: alternate } : raw === null ? { reason: 'holds markup, not a value' } : readResource(type, raw);
    if ('reason' in read) unsupported.push(`${file}:${line} ${name} (${raw ?? '…'}): ${read.reason}; not imported`);
    else values.push({ type: type === 'color' ? 'color' : 'dimension', value: read.value, name, file, line });
  }
  return { values, unsupported };
}

/** Offset of the `)` closing the `(` at `open`, or -1. */
function matchParen(code: string, open: number): number {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === '(') depth++;
    else if (code[k] === ')' && --depth === 0) return k;
  }
  return -1;
}

/** [open, close, dark] of the argument list of every lightColorScheme( / darkColorScheme( call in lexed `code`. */
function colorSchemeArgs(code: string): [number, number, boolean][] {
  const ranges: [number, number, boolean][] = [];
  for (const m of code.matchAll(/\b(light|dark)ColorScheme\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchParen(code, open);
    if (close !== -1) ranges.push([open, close, m[1] === 'dark']);
  }
  return ranges;
}

const COLOR_ROLES: ReadonlySet<string> = new Set(M3_COLOR_ROLES);
// Color(0x…) with its sign and suffix: Int and Long take ARGB, a `u` suffix makes it the ULong constructor (a packed value)
const KT_COLOR = /\bColor\s*\(\s*([-+]?)\s*0[xX]([0-9a-fA-F_]+)([uU]?)[lL]?(?=[\s).])/g;
// a whole numeric token before .dp/.sp (letters and underscores included, so `0x10` or `1_000` is never read in part)
const KT_DIMENSION = /(?<![\w.])(\d\w*(?:\.\d\w*)?|\.\d\w*)\.(dp|sp)\b/g;
// the decimal forms Kotlin's Int/Float/Double .dp and .sp take: underscores between digits, an optional f suffix
const KT_DECIMAL = /^(?:\d+(?:_+\d+)*)?(?:\.\d+(?:_+\d+)*)?[fF]?$/;
// before a sign, what makes it unary: an opening bracket, a separator, an operator or a keyword (else it is binary minus/plus)
const UNARY_BEFORE = /(?:[(\[{,=:;+\-*/%<>!&|?]|\b(?:return|else|in|is|when|if|throw))\s*$/;
// an operator or member call after a literal means the declared value is not the literal itself
const CONTINUES = /^\s*(?:[*/+\-%]|\.\s*[A-Za-z_])/;

/**
 * The unary sign in front of the numeric token at `at` in lexed `code` (`x = -8.dp`, `- 2.dp`), 'exponent' when the token is
 * the tail of an exponent (`1e-3`), or undefined (no sign, or a binary minus/plus as in `Gap - 3.dp`).
 */
function signOf(code: string, at: number): { char: '-' | '+'; at: number } | 'exponent' | undefined {
  let k = at - 1;
  while (k >= 0 && (code[k] === ' ' || code[k] === '\t')) k--;
  const c = code[k];
  if (c !== '-' && c !== '+') return undefined;
  const before = code.slice(Math.max(0, k - 40), k);
  if (k === at - 1 && /(?:^|[^\w.])\.?\d[\w.]*[eE]$/.test(before)) return 'exponent';
  return (k - 40 <= 0 && before.trim() === '') || UNARY_BEFORE.test(before) ? { char: c, at: k } : undefined;
}

function scanKotlin(file: string, src: string): Scanned & { compose: boolean } {
  const { code } = splitKotlin(src);
  const starts = lineStartsOf(code);
  const schemes = colorSchemeArgs(code);
  const roleArg = (offset: number): string | undefined => {
    const before = code.slice(Math.max(0, offset - 160), offset);
    const arg = /(?:^|[(,\s])([A-Za-z_]\w*)\s*=\s*$/.exec(before);
    const inScheme = schemes.some(([open, close]) => offset > open && offset < close);
    return arg && inScheme && COLOR_ROLES.has(arg[1]!) ? arg[1] : undefined;
  };
  const declared = (offset: number, end: number): string | undefined => {
    if (CONTINUES.test(code.slice(end, end + 40))) return undefined;
    const before = code.slice(Math.max(0, offset - 160), offset);
    return /\b(?:val|var)\s+(`[^`\n]+`|[A-Za-z_]\w*)\s*(?::\s*[\w.<>?]+\s*)?=\s*$/.exec(before)?.[1]?.replaceAll('`', '');
  };
  const values: ImportedValue[] = [];
  const unsupported: string[] = [];
  for (const m of code.matchAll(KT_COLOR)) {
    const line = lineAt(starts, m.index);
    const open = code.indexOf('(', m.index);
    const close = matchParen(code, open);
    const digits = m[2]!.replaceAll('_', '');
    const literalEnd = m.index + m[0].length;
    if (close === -1 || code.slice(literalEnd, close).trim() !== '') {
      const text = close === -1 ? m[0] : code.slice(m.index, close + 1);
      unsupported.push(`${file}:${line} ${text.replace(/\s+/g, '')}: wrapped colour literal, not a plain 8-digit ARGB literal; not imported`);
      continue;
    }
    const shown = code.slice(m.index, close + 1).replace(/\s+/g, '');
    if (m[1] !== '') {
      unsupported.push(`${file}:${line} ${shown}: a signed colour literal, not a plain 8-digit ARGB literal; not imported`);
      continue;
    }
    if (m[3] !== '') {
      unsupported.push(`${file}:${line} ${shown}: a ULong is a packed colour value, not ARGB; not imported`);
      continue;
    }
    if (digits.length !== 8) {
      const alpha = digits.length === 6 ? ' (alpha 0 in Compose)' : '';
      unsupported.push(`${file}:${line} ${shown}: not an 8-digit ARGB literal${alpha}; not imported`);
      continue;
    }
    if (schemes.some(([open, end, dark]) => dark && m.index > open && m.index < end)) {
      const role = roleArg(m.index);
      unsupported.push(`${file}:${line} ${role === undefined ? shown : `${role} (${shown})`}: ${DARK('darkColorScheme')}; not imported`);
      continue;
    }
    const name = declared(m.index, close + 1) ?? (CONTINUES.test(code.slice(close + 1, close + 41)) ? undefined : roleArg(m.index));
    values.push({ type: 'color', value: argbToCss(digits), ...(name === undefined ? {} : { name }), file, line });
  }
  for (const m of code.matchAll(KT_DIMENSION)) {
    const line = lineAt(starts, m.index);
    const sign = signOf(code, m.index);
    const token = m[1]!;
    if (!KT_DECIMAL.test(token) || !/\d/.test(token) || sign === 'exponent') {
      const text = sign === 'exponent' ? `${/[\w.+-]*$/.exec(code.slice(0, m.index))![0]}${m[0]}` : m[0];
      unsupported.push(`${file}:${line} ${text}: not a decimal literal; not imported`);
      continue;
    }
    const n = Number(token.replaceAll('_', '').replace(/[fF]$/, '')) * (sign?.char === '-' ? -1 : 1);
    if (!Number.isFinite(n)) {
      unsupported.push(`${file}:${line} ${m[0]}: not a finite number; not imported`);
      continue;
    }
    const name = declared(sign?.at ?? m.index, m.index + m[0].length);
    values.push({ type: 'dimension', value: `${n === 0 ? 0 : n}px`, ...(name === undefined ? {} : { name }), file, line });
  }
  values.sort((a, b) => a.line! - b.line!);
  return { values, unsupported, compose: /\bimport\s+androidx\.compose\./.test(code) };
}

/** The `ID` elements under a detekt baseline's CurrentIssues and ManuallySuppressedIssues (comments are not elements), or why it can't be read. */
function readDetektBaseline(src: string): { current: number; manual: number } | { reason: string } {
  const valid = XMLValidator.validate(src);
  if (valid !== true) return { reason: `line ${valid.err.line}: ${valid.err.msg}` };
  const root = (RES_PARSER.parse(src) as XmlNode[]).find((n) => tagOf(n) !== undefined && tagOf(n) !== '?xml');
  if (root === undefined || tagOf(root) !== 'SmellBaseline') return { reason: `not a detekt baseline: the root element is not <SmellBaseline>` };
  const ids = (section: string): number =>
    childrenOf(root, 'SmellBaseline')
      .filter((n) => tagOf(n) === section)
      .flatMap((n) => childrenOf(n, section))
      .filter((n) => tagOf(n) === 'ID').length;
  return { current: ids('CurrentIssues'), manual: ids('ManuallySuppressedIssues') };
}

export async function scanAndroid(root: string): Promise<ScanSection> {
  const files = await expandRepoGlobs(root, GLOBS, EXCLUDE);
  const values: ImportedValue[] = [];
  const literalCounts: [string, number][] = [];
  const baselines: { text: string; notes: string[] }[] = [];
  const configs: string[] = [];
  const skipped: string[] = [];
  const unreadableBaselines: string[] = [];
  const unsupported: string[] = [];
  let compose = false;
  let layouts = 0;

  for (const file of files) {
    let src: string;
    try {
      src = await readTextSafe(root, file);
    } catch {
      skipped.push(file);
      continue;
    }
    const name = base(file);
    let found: Scanned | null = null;
    if (file.endsWith('.kt')) {
      const r = scanKotlin(file, src);
      found = r;
      compose ||= r.compose;
    } else if (/\/res\/values[^/]*\/[^/]+\.xml$/.test(`/${file}`)) found = scanValuesXml(file, src);
    else if (/^detekt-baseline.*\.xml$/.test(name) || /(?:^|\/)config\/baseline\.xml$/.test(file)) {
      const read = readDetektBaseline(src);
      if ('reason' in read) unreadableBaselines.push(`${file} (${read.reason})`);
      else {
        const { current: n, manual } = read;
        baselines.push({ text: `${file} (${n} ${n === 1 ? 'entry' : 'entries'})`, notes: manual > 0 ? [`${manual} manually suppressed (not recorded)`] : [] });
      }
    } else if (name === 'lint-baseline.xml') {
      const perId = new Map<string, number>();
      for (const m of src.matchAll(/<issue\s[^>]*?\bid\s*=\s*"([^"]+)"/g)) perId.set(m[1]!, (perId.get(m[1]!) ?? 0) + 1);
      const counts = [...perId].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, n]) => `${id}: ${n}`);
      baselines.push({ text: `${file} (${counts.join(', ') || 'no issues'})`, notes: [] });
    } else if (name === 'detekt.yml' || name === 'lint.xml') configs.push(file);
    else if (/\/res\/layout[^/]*\/[^/]+\.xml$/.test(`/${file}`)) layouts++;

    if (found !== null) {
      values.push(...found.values);
      unsupported.push(...found.unsupported);
      if (found.values.length > 0) literalCounts.push([file, found.values.length]);
    }
  }

  const lines: string[] = ['## Android', '', `- Compose: ${compose ? 'detected' : 'not detected'}`];
  if (literalCounts.length > 0) {
    lines.push('- Raw literals (colours and dimensions) per file:');
    for (const [file, n] of literalCounts) lines.push(`  - ${file}: ${n} raw ${n === 1 ? 'literal' : 'literals'}`);
  } else lines.push('- Raw literals: none found');
  for (const b of baselines) lines.push(`- ${b.text}`, ...b.notes.map((n) => `  - ${n}`), `  - ${SUPERSEDED}`);
  for (const c of configs) lines.push(`- Existing config: ${c}`);
  for (const b of unreadableBaselines) lines.push(`- Unreadable baseline: ${b}`);
  for (const s of skipped) lines.push(`- Skipped (unreadable): ${s}`);
  lines.push('- Running detekt and Lint through izzy-ds requires JDK 21.');

  return {
    platform: 'android',
    markdown: `${lines.join('\n')}\n`,
    values,
    unsupported: layouts > 0 && !compose ? [...unsupported, VIEWS_UNSUPPORTED] : unsupported,
  };
}
