// The read-only `adopt` scan (spec §9.2 step 1): which platforms the repo holds, what each adapter finds, whether a
// PRODUCT.md and a DESIGN.md exist, and the raw values an existing DESIGN.md's frontmatter already names, so the
// proposal merges them instead of overwriting the file. Nothing here writes: the command writes the rendered report at
// REPORT_PATH, and nothing else (global constraints).
//
// Hostile repos: the scan itself reads only two root files, each through Plan 0's contained read (a symlink out of the
// repo, a FIFO or a folder is refused, never followed) and each capped at MAX_FILE_BYTES before and after the read. The
// walking of source trees is the adapters' (`Adapter.scan`), under their own budgets.
import { stat } from 'node:fs/promises';
import { isMap, isScalar, LineCounter, parseDocument, type Node as YamlNode } from 'yaml';
import type { Adapter } from '../../core/adapter.js';
import { markdownInline } from '../../core/escape.js';
import type { DtcgType } from '../../core/names.js';
import { readTextSafe, resolveInside } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { PlanError } from '../plan/types.js';

export const REPORT_PATH = '.izzy-ds/adoption-report.md';

export interface ScanResult {
  platforms: Platform[];
  sections: ScanSection[];
  product: boolean;
  design: { present: boolean; values: ImportedValue[] }; // DESIGN.md frontmatter values, with file 'DESIGN.md'
}

const PRODUCT_MD = 'PRODUCT.md';
const DESIGN_MD = 'DESIGN.md';
const MAX_FILE_BYTES = 1024 * 1024;

/** Read-only: asks each adapter in order whether its platform is here, and scans only those that say yes. */
export async function runScan(root: string, adapters: readonly Adapter[]): Promise<ScanResult> {
  const platforms: Platform[] = [];
  const sections: ScanSection[] = [];
  for (const adapter of adapters) {
    if (!(await adapter.detect(root))) continue;
    platforms.push(adapter.platform);
    sections.push(await adapter.scan(root));
  }
  const product = await isRegularFile(root, PRODUCT_MD);
  if (!(await isRegularFile(root, DESIGN_MD))) return { platforms, sections, product, design: { present: false, values: [] } };
  return { platforms, sections, product, design: { present: true, values: designValues(await readCapped(root, DESIGN_MD)) } };
}

// True for a regular file at `rel`, resolved inside the root; a symlink that leads out of it is refused (UnsafePathError).
async function isRegularFile(root: string, rel: string): Promise<boolean> {
  const abs = await resolveInside(root, rel);
  try {
    return (await stat(abs)).isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return false;
    throw err;
  }
}

async function readCapped(root: string, rel: string): Promise<string> {
  const tooLarge = () => new PlanError('invalid', `${rel} is larger than 1 MiB; izzy-ds reads it only up to that size`);
  if ((await stat(await resolveInside(root, rel))).size > MAX_FILE_BYTES) throw tooLarge();
  const text = await readTextSafe(root, rel);
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw tooLarge(); // it grew since
  return text;
}

/**
 * The leading `---` block of `text`, as Plan 1's DESIGN.md reader finds it (an optional BOM, a first line of exactly
 * `---`, closed by the next line of exactly `---`), with the 1-based file line its first YAML line is on. Null when
 * there is no closed block.
 */
function frontmatter(text: string): { yaml: string; firstLine: number } | null {
  const body = text.startsWith('﻿') ? text.slice(1) : text;
  const open = /^---(?:\r\n|\n)/.exec(body);
  if (open === null) return null;
  for (let pos = open[0].length; pos <= body.length; ) {
    const nl = body.indexOf('\n', pos);
    const end = nl === -1 ? body.length : nl;
    if (body.slice(pos, end).replace(/\r$/, '') === '---') return { yaml: body.slice(open[0].length, pos), firstLine: 2 };
    if (nl === -1) return null;
    pos = nl + 1;
  }
  return null;
}

// DESIGN.md typography properties (spec §9.3; Plan 1 renderFrontmatter's TYPOGRAPHY_KEYS) and their DTCG types.
// lineHeight is unitless (`number`) unless it carries a unit.
const TYPOGRAPHY_TYPES: Readonly<Record<string, (v: string) => DtcgType>> = {
  fontFamily: () => 'fontFamily',
  fontSize: () => 'dimension',
  fontWeight: () => 'fontWeight',
  lineHeight: (v) => (/^-?\d+(?:\.\d+)?$/.test(v) ? 'number' : 'dimension'),
  letterSpacing: () => 'dimension',
};
// DESIGN.md component properties that take a raw value (Plan 1 projection's COMPONENT_PROPS); `typography` takes
// only a reference, so it has none.
const COMPONENT_TYPES: Readonly<Record<string, DtcgType>> = {
  backgroundColor: 'color',
  textColor: 'color',
  rounded: 'dimension',
  padding: 'dimension',
  size: 'dimension',
  height: 'dimension',
  width: 'dimension',
};

/**
 * The raw values of a DESIGN.md's frontmatter groups `colors`, `typography`, `rounded`, `spacing` and `components`, in
 * file order, each named by its path (`colors.accent`, `components.button.padding`). A reference (`{colors.accent}`)
 * isn't a raw value, and anything but a string or number scalar (an alias, a list) is skipped. A file with no
 * frontmatter, or one that isn't a YAML mapping, holds none.
 */
function designValues(text: string): ImportedValue[] {
  const fm = frontmatter(text);
  if (fm === null) return [];
  const lines = new LineCounter();
  const doc = parseDocument(fm.yaml, { lineCounter: lines });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return [];
  const out: ImportedValue[] = [];
  const add = (type: DtcgType, node: YamlNode, name: string) => {
    if (!isScalar(node) || (typeof node.value !== 'string' && typeof node.value !== 'number')) return;
    const value = String(node.value).trim();
    if (value === '' || /^\{.*\}$/.test(value)) return;
    const line = node.range ? lines.linePos(node.range[0]).line + fm.firstLine - 1 : undefined;
    out.push({ type, value, name, file: DESIGN_MD, ...(line !== undefined ? { line } : {}) });
  };
  const entries = (node: unknown): Array<[string, YamlNode]> => {
    if (!isMap(node)) return [];
    return node.items.flatMap((pair) => (isScalar(pair.key) && pair.value != null ? [[String(pair.key.value), pair.value as YamlNode]] : []));
  };
  for (const [group, node] of entries(doc.contents)) {
    if (group === 'colors') for (const [k, v] of entries(node)) add('color', v, `colors.${k}`);
    else if (group === 'rounded' || group === 'spacing') for (const [k, v] of entries(node)) add('dimension', v, `${group}.${k}`);
    else if (group === 'typography')
      for (const [style, props] of entries(node))
        for (const [k, v] of entries(props)) {
          const type = Object.hasOwn(TYPOGRAPHY_TYPES, k) ? TYPOGRAPHY_TYPES[k] : undefined;
          if (type && isScalar(v)) add(type(String(v.value).trim()), v, `typography.${style}.${k}`);
        }
    else if (group === 'components')
      for (const [component, props] of entries(node))
        for (const [k, v] of entries(props)) if (Object.hasOwn(COMPONENT_TYPES, k)) add(COMPONENT_TYPES[k], v, `components.${component}.${k}`);
  }
  return out;
}

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

// An inline code span holding `s` verbatim: fenced by one more backtick than its longest run.
function codeSpan(s: string): string {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s.replace(/\r\n|\r|\n/g, ' ')}${pad}${fence}`;
}

/**
 * The adoption report (spec §9.2 step 1), in this order: the title and the line that says what ran, platforms, product
 * and design files, the raw values per file, one section per scanned platform holding its adapter's markdown verbatim
 * (where tokens live today, the i18n setup and existing accessibility tests are that markdown's contract, Plans 4–6),
 * what isn't checked (spec §7.1a) and the next step. Every path and value from the repo is escaped as inline markdown.
 * `cli` is the pinned izzy-ds prefix (Task 2's cliCommand).
 */
export function renderAdoptionReport(scan: ScanResult, version: string, date: string, cli: string): string {
  const md = markdownInline;
  const out: string[] = [];
  // A version or date is mid-sentence, so markdownInline's line-start escapes (`0\.1.0`) would only show; one with
  // nothing markdown could read is printed as it is.
  const plain = (s: string) => (/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(s) ? s : md(s));
  out.push('# izzy-ds adoption report', '', `Generated by izzy-ds ${plain(version)} on ${plain(date)}. This scan changed nothing else.`, '');

  out.push('## Platforms', '');
  if (scan.platforms.length === 0) out.push('No supported platform was detected.');
  else for (const p of scan.platforms) out.push(`- ${md(p)}`);
  out.push('');

  out.push('## Product and design files', '');
  out.push(`- ${PRODUCT_MD}: ${scan.product ? 'found' : 'not found'}`);
  const n = scan.design.values.length;
  out.push(
    `- ${DESIGN_MD}: ${
      !scan.design.present
        ? 'not found'
        : n === 0
          ? 'found, with no frontmatter values; the proposal merges into it and never overwrites it'
          : `found, with ${n} frontmatter value${n === 1 ? '' : 's'}; the proposal merges them and never overwrites it`
    }`,
  );
  out.push('');

  out.push('## Raw values per file', '');
  const rows = new Map<string, { file: string; source: string; colors: string[]; dimensions: string[]; other: string[] }>();
  const collect = (values: readonly ImportedValue[], source: string) => {
    for (const v of values) {
      const key = `${v.file}\u0000${source}`;
      let row = rows.get(key);
      if (row === undefined) rows.set(key, (row = { file: v.file, source, colors: [], dimensions: [], other: [] }));
      const bucket = v.type === 'color' ? row.colors : v.type === 'dimension' ? row.dimensions : row.other;
      if (!bucket.includes(v.value)) bucket.push(v.value);
    }
  };
  for (const s of scan.sections) collect(s.values, s.platform);
  collect(scan.design.values, 'DESIGN.md frontmatter');
  if (rows.size === 0) out.push('No raw values were found.');
  else {
    out.push('| File | Platform | Colors | Dimensions | Other |', '| --- | --- | --- | --- | --- |');
    const sorted = [...rows.values()].sort((a, b) => byCodePoint(a.file, b.file) || byCodePoint(a.source, b.source));
    const cell = (vs: string[]) => vs.map(md).join(', ');
    for (const r of sorted) out.push(`| ${md(r.file)} | ${md(r.source)} | ${cell(r.colors)} | ${cell(r.dimensions)} | ${cell(r.other)} |`);
  }
  out.push('');

  for (const s of scan.sections) {
    out.push(`## ${md(s.platform)}`, '');
    out.push(s.markdown.trim() === '' ? `The ${md(s.platform)} adapter reported nothing more.` : s.markdown.replace(/\s+$/, ''));
    out.push('');
  }

  out.push('## Not checked (unsupported styling)', '');
  const unsupported = scan.sections.flatMap((s) => s.unsupported.map((u) => `- ${md(s.platform)}: ${md(u)}`));
  if (unsupported.length === 0) out.push('Nothing found is outside what izzy-ds checks.');
  else out.push(...unsupported);
  out.push('');

  out.push('## Next steps', '', `- Run ${codeSpan(`${cli} adopt --propose`)} to propose tokens from these values.`, '');
  return out.join('\n');
}
