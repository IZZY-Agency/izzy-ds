// Renders the two files the DESIGN.md projection (Task 7) lands in: the DESIGN.md YAML frontmatter and the impeccable
// sidecar (spec §9.3). Pure: no I/O. Task 9 reads and writes the files at homeLayout(config).design and .sidecar.
//
// Ownership (spec §9.3): the kit owns the frontmatter and the sidecar's generated part (`schemaVersion`, `title`,
// `extensions`); the prose below the frontmatter and the sidecar's `components`, `narrative` and any other key belong to
// the project (or to impeccable) and are copied verbatim. No timestamp is ever written: impeccable decides staleness
// from file mtimes (skill-v4.7.0 crates/context/src/staleness.rs) and never reads `generatedAt`.
import { parse } from 'yaml';
import { yamlScalar } from '../../core/escape.js';
import { plainNumber, type DesignMdFrontmatter, type DesignMdTypography, type Projection } from './projection.js';

import { DesignMdError } from './errors.js';

export { DesignMdError } from './errors.js';

const q = yamlScalar;
const TYPOGRAPHY_KEYS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'] as const;

// UTF-8 byte order is code-point order (never localeCompare).
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** The DESIGN.md frontmatter block, `---\n … ---\n`. Every scalar is a quoted string: design.md reads numbers only from strings. */
export function renderFrontmatter(fm: DesignMdFrontmatter): string {
  const lines = ['---', `version: ${q('alpha')}`, `name: ${q(fm.name)}`];
  if (fm.description !== undefined) lines.push(`description: ${q(fm.description)}`);
  const map = (section: string, entries: [string, string][]) => {
    if (entries.length === 0) return;
    lines.push(`${section}:`);
    for (const [k, v] of entries) lines.push(`  ${q(k)}: ${q(v)}`);
  };
  map('colors', Object.entries(fm.colors));
  if (Object.keys(fm.typography).length > 0) {
    lines.push('typography:');
    for (const [name, t] of Object.entries(fm.typography)) {
      lines.push(`  ${q(name)}:`);
      for (const key of TYPOGRAPHY_KEYS) {
        const v = (t as DesignMdTypography)[key];
        lines.push(`    ${key}: ${q(typeof v === 'number' ? plainNumber(v) : v)}`); // fontWeight, lineHeight: never an exponent
      }
    }
  }
  map('rounded', Object.entries(fm.rounded));
  map('spacing', Object.entries(fm.spacing));
  if (Object.keys(fm.components).length > 0) {
    lines.push('components:');
    for (const [name, props] of Object.entries(fm.components)) {
      lines.push(`  ${q(name)}:`);
      for (const [k, v] of Object.entries(props)) lines.push(`    ${q(k)}: ${q(v)}`);
    }
  }
  lines.push('---');
  return `${lines.join('\n')}\n`;
}

/**
 * `frontmatter` followed by the prose of `existing`, byte for byte. A frontmatter block opens with a first line of
 * exactly `---` (LF or CRLF; an optional leading BOM is kept) and closes at the next line of exactly `---`; the body is
 * every byte after that line's terminator. An opening with no closing line throws.
 */
export function spliceFrontmatter(existing: string | null, frontmatter: string): string {
  if (existing === null) return frontmatter;
  const found = locateFrontmatter(existing);
  if (found.kind === 'none') return `${existing.startsWith('\uFEFF') ? '\uFEFF' : ''}${frontmatter}${existing.startsWith('\uFEFF') ? existing.slice(1) : existing}`;
  if (found.kind === 'unreadable') {
    if (found.why === 'delimiter')
      throw new DesignMdError(`DESIGN.md has the line ${JSON.stringify(found.line)} inside its leading \`---\` block; it looks like a delimiter but isn't exactly \`---\`. Fix it by hand`);
    throw new DesignMdError('DESIGN.md opens a frontmatter block with `---` but never closes it; close it, or remove the opening line');
  }
  assertFrontmatter(found.yaml);
  return `${found.bom}${frontmatter}${found.after}`;
}

/** What `locateFrontmatter` finds at the top of a DESIGN.md. */
export type FrontmatterLocation =
  | { kind: 'none' }
  | { kind: 'unreadable'; why: 'delimiter'; line: string }
  | { kind: 'unreadable'; why: 'unclosed' }
  | { kind: 'block'; yaml: string; firstLine: number; bom: string; after: string };

/**
 * The one locator of a DESIGN.md's leading `---` block: it opens (after an optional BOM) with a first line of exactly
 * `---` (LF or CRLF) and closes at the next line of exactly `---`. `none` when the text doesn't open that way;
 * `unreadable` when the block is never closed (`unclosed`) or a line before the closing one looks like a delimiter
 * but isn't exactly `---` (`delimiter`: `...`, or `---` with trailing blanks), which the splice refuses too; else the
 * YAML span, the 1-based file line it starts on, the BOM and every byte after the closing line.
 */
export function locateFrontmatter(text: string): FrontmatterLocation {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  const open = /^---(?:\r\n|\n)/.exec(body);
  if (open === null) return { kind: 'none' };
  const start = open[0].length;
  for (let pos = start; pos <= body.length; ) {
    const nl = body.indexOf('\n', pos);
    const end = nl === -1 ? body.length : nl;
    const line = body.slice(pos, end).replace(/\r$/, '');
    if (/^(---|\.\.\.)[ \t]*$/.test(line)) {
      if (line !== '---') return { kind: 'unreadable', why: 'delimiter', line };
      return { kind: 'block', yaml: body.slice(start, pos), firstLine: 2, bom, after: body.slice(nl === -1 ? body.length : nl + 1) };
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return { kind: 'unreadable', why: 'unclosed' };
}

/** Every top-level key renderFrontmatter can write: the kit owns all of a DESIGN.md frontmatter (spec §9.3). */
export const FRONTMATTER_KEYS = ['version', 'name', 'description', 'colors', 'typography', 'rounded', 'spacing', 'components'];

/**
 * The top-level keys of the leading `---` block of `text`, as spliceFrontmatter finds it (after an optional BOM, closed
 * by the next line of exactly `---`): [] when there is no such block, null when there is one izzy-ds can't read as a
 * YAML mapping (unterminated, closed by `...`, not YAML, not a mapping).
 */
export function frontmatterKeys(text: string): string[] | null {
  const found = locateFrontmatter(text);
  if (found.kind === 'none') return [];
  if (found.kind === 'unreadable') return null;
  let value: unknown;
  try {
    value = parse(found.yaml);
  } catch {
    return null;
  }
  if (value === null || value === undefined) return [];
  return typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : null;
}

/**
 * Whether `text` is a design-system DESIGN.md as the kit writes one: it opens (after an optional BOM) with a `---` block,
 * closed by the next line of exactly `---` as spliceFrontmatter reads it, that parses as a YAML mapping holding the
 * keys renderFrontmatter always writes, a string `version` and a string `name`. An architecture doc that happens to be
 * called DESIGN.md has no such block.
 */
export function isDesignMdDocument(text: string): boolean {
  const found = locateFrontmatter(text);
  if (found.kind !== 'block') return false;
  let value: unknown;
  try {
    value = parse(found.yaml);
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { version, name } = value as Record<string, unknown>;
  return typeof version === 'string' && typeof name === 'string';
}

/** Throws unless `span` is empty or YAML mapping with a DESIGN.md key: the kit never replaces prose. */
function assertFrontmatter(span: string): void {
  if (span === '') return;
  let value: unknown;
  try {
    value = parse(span);
  } catch {
    value = undefined;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && FRONTMATTER_KEYS.some((k) => Object.hasOwn(value as object, k))) return;
  throw new DesignMdError(
    'the leading `---` block of DESIGN.md is not DESIGN.md frontmatter (not a YAML mapping with a DESIGN.md key such as name or colors), so izzy-ds will not replace it; move or fix it by hand',
  );
}

// The one parse of an existing sidecar: its top-level object, or null when `json` isn't one (JSON.parse also refuses a
// leading byte order mark). renderSidecar, sidecarGeneratedPart and isSidecarObject all go through it.
function parseObject(json: string | null): Record<string, unknown> | null {
  if (json === null) return null;
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** True when renderSidecar keeps `json`'s project-owned part: it parses as a JSON object. */
export function isSidecarObject(json: string): boolean {
  return parseObject(json) !== null;
}

interface MemberText {
  key: string; // decoded
  keyText: string; // the key as written, quotes included
  valueText: string; // the value as written
}

/**
 * The top-level members of `json`, which must be a JSON object (JSON.parse accepts it), each as the exact source text
 * of its key and value. Nested values are skipped over, not parsed: brackets inside strings and escaped quotes are
 * seen as string content. A key that appears more than once is given once, at its last occurrence, as JSON.parse
 * keeps it.
 */
function topLevelMembers(json: string): MemberText[] {
  let i = 0;
  const bad = () => new Error(`not a JSON object at offset ${i}`); // unreachable: callers parse the text first
  const space = () => {
    while (i < json.length && (json[i] === ' ' || json[i] === '\t' || json[i] === '\n' || json[i] === '\r')) i++;
  };
  const string = () => {
    if (json[i] !== '"') throw bad();
    for (i++; i < json.length && json[i] !== '"'; i++) if (json[i] === '\\') i++; // an escape covers the next character
    if (i >= json.length) throw bad();
    i++;
  };
  const value = () => {
    if (json[i] === '"') return string();
    if (json[i] === '{' || json[i] === '[') {
      let depth = 0;
      while (i < json.length) {
        const c = json[i];
        if (c === '"') {
          string();
          continue;
        }
        if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') depth--;
        i++;
        if (depth === 0) return;
      }
      throw bad();
    }
    const start = i; // a number, true, false or null
    while (i < json.length && !',}] \t\n\r'.includes(json[i]!)) i++;
    if (i === start) throw bad();
  };

  const byKey = new Map<string, MemberText>();
  space();
  if (json[i] !== '{') throw bad();
  i++;
  space();
  if (json[i] === '}') return [];
  for (;;) {
    space();
    const keyStart = i;
    string();
    const keyText = json.slice(keyStart, i);
    space();
    if (json[i] !== ':') throw bad();
    i++;
    space();
    const valueStart = i;
    value();
    const key = JSON.parse(keyText) as string;
    byKey.delete(key); // the last occurrence wins, in its own position
    byKey.set(key, { key, keyText, valueText: json.slice(valueStart, i) });
    space();
    if (json[i] === ',') {
      i++;
      continue;
    }
    if (json[i] === '}') return [...byKey.values()];
    throw bad();
  }
}

const GENERATED_KEYS = new Set(['schemaVersion', 'title', 'extensions']);

/**
 * The sidecar text. The generated part (`schemaVersion`, `title`, `extensions`) is rendered fresh and comes first. The
 * project-owned part follows, copied from `existing`: `components` (else `[]`), `narrative` (when present), then every
 * other key in code-point order. Each project-owned member is its original source text, never parsed and re-serialised,
 * so a number JSON.parse would round (an id past 2^53, `1e400`, `1.0`) or a duplicate key inside a value stays as the
 * project wrote it. Unparseable or non-object `existing` counts as absent.
 */
export function renderSidecar(p: Projection, title: string, existing: string | null): string {
  const kept = existing !== null && parseObject(existing) !== null ? topLevelMembers(existing).filter((m) => !GENERATED_KEYS.has(m.key)) : [];
  const take = (key: string) => kept.find((m) => m.key === key);
  const components = take('components');
  const narrative = take('narrative');
  const others = kept.filter((m) => m.key !== 'components' && m.key !== 'narrative').sort((a, b) => byCodePoint(a.key, b.key));
  const members = [
    components === undefined ? '"components": []' : `${components.keyText}: ${components.valueText}`,
    ...[...(narrative === undefined ? [] : [narrative]), ...others].map((m) => `${m.keyText}: ${m.valueText}`),
  ];
  const head = Object.create(null) as Record<string, unknown>;
  head.schemaVersion = 2;
  head.title = title;
  head.extensions = p.extensions;
  const generated = JSON.stringify(head, null, 2); // '{\n  …\n}'
  return `${generated.slice(0, -2)},\n${members.map((m) => `  ${m}`).join(',\n')}\n}\n`;
}

/** The generated part of a sidecar (spec §9.3: header + extensions); null when `json` isn't a JSON object. */
export function sidecarGeneratedPart(json: string): { schemaVersion: unknown; title: unknown; extensions: unknown } | null {
  const o = parseObject(json);
  if (o === null) return null;
  return {
    schemaVersion: Object.hasOwn(o, 'schemaVersion') ? o.schemaVersion : undefined,
    title: Object.hasOwn(o, 'title') ? o.title : undefined,
    extensions: Object.hasOwn(o, 'extensions') ? o.extensions : undefined,
  };
}
