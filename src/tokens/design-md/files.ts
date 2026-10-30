// Renders the two files the DESIGN.md projection (Task 7) lands in: the DESIGN.md YAML frontmatter and the impeccable
// sidecar (spec §9.3). Pure: no I/O. Task 9 reads and writes the files at homeLayout(config).design and .sidecar.
//
// Ownership (spec §9.3): the kit owns the frontmatter and the sidecar's generated part (`schemaVersion`, `title`,
// `extensions`); the prose below the frontmatter and the sidecar's `components`, `narrative` and any other key belong to
// the project (or to impeccable) and are copied verbatim. No timestamp is ever written: impeccable decides staleness
// from file mtimes (skill-v4.7.0 crates/context/src/staleness.rs) and never reads `generatedAt`.
import { parse } from 'yaml';
import { yamlScalar } from '../../core/escape.js';
import type { DesignMdFrontmatter, DesignMdTypography, Projection } from './projection.js';

export class DesignMdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesignMdError';
  }
}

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
      for (const key of TYPOGRAPHY_KEYS) lines.push(`    ${key}: ${q(String((t as DesignMdTypography)[key]))}`);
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
  const bom = existing.startsWith('﻿') ? '﻿' : '';
  const text = existing.slice(bom.length);
  const open = /^---(?:\r\n|\n)/.exec(text);
  if (open === null) return `${bom}${frontmatter}${text}`;
  const start = open[0].length;
  let pos = start;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? text.length : nl;
    const line = text.slice(pos, end).replace(/\r$/, '');
    if (/^(---|\.\.\.)[ \t]*$/.test(line)) {
      if (line !== '---')
        throw new DesignMdError(`DESIGN.md has the line ${JSON.stringify(line)} inside its leading \`---\` block; it looks like a delimiter but isn't exactly \`---\`. Fix it by hand`);
      assertFrontmatter(text.slice(start, pos));
      return `${bom}${frontmatter}${text.slice(nl === -1 ? text.length : nl + 1)}`;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  throw new DesignMdError('DESIGN.md opens a frontmatter block with `---` but never closes it; close it, or remove the opening line');
}

const FRONTMATTER_KEYS = ['version', 'name', 'description', 'colors', 'typography', 'rounded', 'spacing', 'components'];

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

/**
 * The sidecar text. The generated part (`schemaVersion`, `title`, `extensions`) comes first, then the project-owned part
 * copied from `existing`: `components` (else `[]`), `narrative` (when present), then every other key in code-point order.
 * Unparseable or non-object `existing` counts as absent.
 */
export function renderSidecar(p: Projection, title: string, existing: string | null): string {
  const old = parseObject(existing);
  const out = Object.create(null) as Record<string, unknown>;
  out.schemaVersion = 2;
  out.title = title;
  out.extensions = p.extensions;
  out.components = old !== null && Object.hasOwn(old, 'components') ? old.components : [];
  if (old !== null && Object.hasOwn(old, 'narrative')) out.narrative = old.narrative;
  if (old !== null) {
    const generated = new Set(['schemaVersion', 'title', 'extensions', 'components', 'narrative']);
    for (const key of Object.keys(old).sort(byCodePoint)) if (!generated.has(key)) out[key] = old[key];
  }
  return `${JSON.stringify(out, null, 2)}\n`;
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
