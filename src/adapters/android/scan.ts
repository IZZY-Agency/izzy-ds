// Adoption scan for an existing Android project (Plan 6 Task 10). Read-only: it reports what the files hold.
import { expandRepoGlobs } from '../../core/glob.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { lineAt, lineStartsOf, splitKotlin } from './kotlin-text.js';
import { M3_COLOR_ROLES } from './m3-roles.js';

const GLOBS = [
  '**/*.kt',
  '**/colors.xml',
  '**/dimens.xml',
  '**/detekt-baseline*.xml',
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

const blankXmlComments = (src: string): string => src.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n\r]/g, ' '));

type Scanned = { values: ImportedValue[]; unsupported: string[] };

function scanColorsXml(file: string, src: string): Scanned {
  const text = blankXmlComments(src);
  const starts = lineStartsOf(text);
  const values: ImportedValue[] = [];
  for (const m of text.matchAll(/<color\s+[^>]*?name\s*=\s*"([^"]+)"[^>]*>([^<]*)<\/color>/g)) {
    const value = xmlColorToCss(m[2]!);
    if (value !== null) values.push({ type: 'color', value, name: m[1]!, file, line: lineAt(starts, m.index) });
  }
  return { values, unsupported: [] };
}

const UNIT_REASON: Record<string, string> = {
  px: 'px is density-dependent',
  mm: 'mm is a physical unit',
  in: 'in is a physical unit',
  pt: 'pt is a physical unit',
};

function scanDimensXml(file: string, src: string): Scanned {
  const text = blankXmlComments(src);
  const starts = lineStartsOf(text);
  const values: ImportedValue[] = [];
  const unsupported: string[] = [];
  for (const m of text.matchAll(/<dimen\s+[^>]*?name\s*=\s*"([^"]+)"[^>]*>\s*(-?\d+(?:\.\d+)?)([a-z]+)\s*<\/dimen>/g)) {
    const line = lineAt(starts, m.index);
    const unit = m[3]!;
    if (unit === 'dp' || unit === 'dip' || unit === 'sp') {
      values.push({ type: 'dimension', value: `${Number(m[2])}px`, name: m[1]!, file, line });
    } else {
      unsupported.push(`${file}:${line} ${m[1]!} (${m[2]!}${unit}): ${UNIT_REASON[unit] ?? `${unit} is not a dp/sp unit`}; not imported`);
    }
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

/** [open, close] offsets of the argument list of every lightColorScheme( / darkColorScheme( call in lexed `code`. */
function colorSchemeArgs(code: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const m of code.matchAll(/\b(?:light|dark)ColorScheme\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchParen(code, open);
    if (close !== -1) ranges.push([open, close]);
  }
  return ranges;
}

const COLOR_ROLES: ReadonlySet<string> = new Set(M3_COLOR_ROLES);
const KT_COLOR = /\bColor\s*\(\s*0[xX]([0-9a-fA-F_]+)[uU]?[lL]?(?=[\s).])/g;
const KT_DIMENSION = /(?<![\w.])(\d+(?:\.\d+)?)\.(dp|sp)\b/g;
// an operator or member call after a literal means the declared value is not the literal itself
const CONTINUES = /^\s*(?:[*/+\-%]|\.\s*[A-Za-z_])/;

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
    const digits = m[1]!.replaceAll('_', '');
    const literalEnd = m.index + m[0].length;
    if (close === -1 || code.slice(literalEnd, close).trim() !== '') {
      const text = close === -1 ? m[0] : code.slice(m.index, close + 1);
      unsupported.push(`${file}:${line} ${text.replace(/\s+/g, '')}: wrapped colour literal, not a plain 8-digit ARGB literal; not imported`);
      continue;
    }
    if (digits.length !== 8) {
      const alpha = digits.length === 6 ? ' (alpha 0 in Compose)' : '';
      unsupported.push(`${file}:${line} ${code.slice(m.index, close + 1).replace(/\s+/g, '')}: not an 8-digit ARGB literal${alpha}; not imported`);
      continue;
    }
    const name = declared(m.index, close + 1) ?? (CONTINUES.test(code.slice(close + 1, close + 41)) ? undefined : roleArg(m.index));
    values.push({ type: 'color', value: argbToCss(digits), ...(name === undefined ? {} : { name }), file, line });
  }
  for (const m of code.matchAll(KT_DIMENSION)) {
    const name = declared(m.index, m.index + m[0].length);
    values.push({ type: 'dimension', value: `${Number(m[1])}px`, ...(name === undefined ? {} : { name }), file, line: lineAt(starts, m.index) });
  }
  values.sort((a, b) => a.line! - b.line!);
  return { values, unsupported, compose: /\bimport\s+androidx\.compose\./.test(code) };
}

const countMatches = (src: string, re: RegExp): number => [...src.matchAll(re)].length;

export async function scanAndroid(root: string): Promise<ScanSection> {
  const files = await expandRepoGlobs(root, GLOBS, EXCLUDE);
  const values: ImportedValue[] = [];
  const literalCounts: [string, number][] = [];
  const baselines: { text: string; notes: string[] }[] = [];
  const configs: string[] = [];
  const skipped: string[] = [];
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
    } else if (name === 'colors.xml') found = scanColorsXml(file, src);
    else if (name === 'dimens.xml') found = scanDimensXml(file, src);
    else if (/^detekt-baseline.*\.xml$/.test(name)) {
      const section = (tag: string): string => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(src)?.[1] ?? '';
      const n = countMatches(section('CurrentIssues'), /<ID>/g);
      const manual = countMatches(section('ManuallySuppressedIssues'), /<ID>/g);
      baselines.push({ text: `${file} (${n} ${n === 1 ? 'entry' : 'entries'})`, notes: manual > 0 ? [`${manual} manually suppressed (not recorded)`] : [] });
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
  for (const s of skipped) lines.push(`- Skipped (unreadable): ${s}`);
  lines.push('- Running detekt and Lint through izzy-ds requires JDK 21.');

  return {
    platform: 'android',
    markdown: `${lines.join('\n')}\n`,
    values,
    unsupported: layouts > 0 && !compose ? [...unsupported, VIEWS_UNSUPPORTED] : unsupported,
  };
}
