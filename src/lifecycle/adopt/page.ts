// The visual approval page (Task 11): static HTML with no scripts and no external resources, built from values read
// out of a repository izzy-ds does not control. No value reaches the page as markup, a URL or CSS that can load
// anything:
// - every text goes through xmlText, every attribute value through xmlAttr, after `visible` has turned each character
//   neither can hold (controls, lone surrogates, U+FFFE/U+FFFF) or that could make the text read differently from what
//   it is (bidi controls, default-ignorable characters, line and paragraph separators) into a printed code point such as [U+0007];
// - a colour appears only as culori formatHex output, `#rrggbb`, in `style="background:#rrggbb"`;
// - a size appears only as a number, in `style="width:<n>px"`;
// - a font sample is `font-family:` followed by cssString of each family, and no `@font-face` exists, so a family
//   name can only match an installed font. The sample text is the token's own value and name, never invented copy.
import { cssString, xmlAttr, xmlText } from '../../core/escape.js';
import type { Platform } from '../../core/types.js';
import { APPEARANCES } from '../../tokens/resolver.js';
import {
  PROPOSAL_SECTIONS,
  representativeValue,
  standardPurpose,
  unmappedRequired,
  type Proposal,
  type ProposalCluster,
  type ProposalMember,
  type ProposalSection,
} from './proposal.js';
import { dimensionPx, displayHex, fontFamilies, parseColor } from './values.js';

const SECTION_TITLES: Record<ProposalSection, string> = {
  palette: 'Palette',
  type: 'Type',
  spacing: 'Spacing',
  radius: 'Radius',
  unclassified: 'Unclassified',
};

const IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;

function hidden(cp: number): boolean {
  return (
    cp < 0x20 ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0xfffe ||
    cp === 0xffff ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x061c || // ARABIC LETTER MARK, a bidi control
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    IGNORABLE.test(String.fromCodePoint(cp)) || // zero-width and other characters a reader can't see (U+200B-200F, U+2060-206F, U+FEFF, U+00AD, ...)
    (cp >= 0xd800 && cp <= 0xdfff) // a lone surrogate: a paired one is read as its code point
  );
}

/** The text with every character the page must not carry raw printed as [U+XXXX]. */
function visible(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    out += hidden(cp) ? `[U+${cp.toString(16).toUpperCase().padStart(4, '0')}]` : ch;
  }
  return out;
}

const t = (s: string) => xmlText(visible(s));
const HEX6 = /^#[0-9a-f]{6}$/;

function swatch(hex: string | null): string {
  return hex !== null && HEX6.test(hex) ? `<span class="swatch" style="background:${hex}"></span>` : '';
}

function colorHex(raw: string): string | null {
  const c = parseColor(raw);
  return c ? displayHex(c) : null;
}

// CSS Fonts 4 generic family keywords: written bare, since a quoted one names a font called "sans-serif".
const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong']);

// A font family list that cssString can hold, or null (a family with a control character gets no sample).
function fontStyle(raw: string): string | null {
  const list = fontFamilies(raw);
  if (list === null || list.some((f) => [...f].some((ch) => hidden(ch.codePointAt(0)!)))) return null;
  return `font-family: ${list.map((f) => (GENERIC_FAMILIES.has(f) ? f : cssString(f))).join(', ')}`;
}

function where(m: ProposalMember): string {
  return t(m.line !== undefined ? `${m.file}:${m.line}` : m.file);
}

function sample(c: ProposalCluster): string {
  const raw = representativeValue(c);
  if (c.kind === 'color') return swatch(colorHex(raw));
  if (c.kind === 'dimension') {
    const px = dimensionPx(raw);
    if (px === null) return '';
    const width = Math.min(Math.max(px, 0), 480);
    return `<span class="bar" style="width:${String(width)}px"></span>`;
  }
  if (c.kind === 'fontFamily') {
    const style = fontStyle(raw);
    const label = c.members.find((m) => m.name !== undefined)?.name;
    const text = label !== undefined ? `${raw} ${label}` : raw;
    return style === null ? '' : `<span class="font" style="${xmlAttr(style)}">${t(text)}</span>`;
  }
  return '';
}

function filesOf(members: readonly ProposalMember[]): string {
  const files = [...new Set(members.map((m) => m.file))];
  return files.map((f) => `<code>${t(f)}</code>`).join(', ');
}

function clusterRow(c: ProposalCluster): string {
  const status = (c.skip ? 'skipped' : c.approved ? 'approved' : 'not approved yet') + (c.origin === 'hand' ? ' · added by hand' : '');
  const names = [...new Set(c.members.flatMap((m) => (m.name === undefined ? [] : [m.name])))];
  const lines = [
    `<li class="cluster">`,
    `<div class="head">${sample(c)}<code class="value">${t(c.representative)}</code>`,
    ` <span class="name">${c.proposedName === null ? 'no name proposed yet' : t(c.proposedName)}</span>`,
    c.standardName !== null ? ` <span class="standard">standard: ${t(c.standardName)}</span>` : '',
    ` <span class="meta">${t(c.tier)} · ${status} · ${String(c.members.length)} ${c.members.length === 1 ? 'value' : 'values'}</span></div>`,
    `<div class="id">id <code>${t(c.id)}</code></div>`,
    names.length > 0 ? `<div class="names">names: ${names.map((n) => `<code>${t(n)}</code>`).join(', ')}</div>` : '',
    `<ul class="members">${c.members.map((m) => `<li><code>${t(m.value)}</code> ${t(m.platform)} ${where(m)}</li>`).join('')}</ul>`,
    `</li>`,
  ];
  return lines.join('');
}

function count(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function section(p: Proposal, s: ProposalSection): string {
  const clusters = p.clusters.filter((c) => c.section === s);
  const members = clusters.flatMap((c) => c.members);
  const head = `<h2>${SECTION_TITLES[s]} <span class="count">${count(clusters.length, 'cluster', 'clusters')}, ${count(members.length, 'value', 'values')}</span></h2>`;
  if (clusters.length === 0) return `<section>${head}<p>Nothing found.</p></section>`;
  return `<section>${head}<p class="files">From ${filesOf(members)}</p><ul>${clusters.map(clusterRow).join('')}</ul></section>`;
}

function appearancesSection(p: Proposal): string {
  const slots = new Map(p.clusters.filter((c) => c.kind === 'color' && c.proposedName !== null).map((c) => [c.proposedName!, c]));
  const mapped = APPEARANCES.filter((a) => p.appearances[a] !== undefined);
  const total = mapped.reduce((n, a) => n + Object.keys(p.appearances[a]!).length, 0);
  const head = `<h2>Appearances <span class="count">${count(mapped.length, 'appearance', 'appearances')}, ${count(total, 'mapping', 'mappings')}</span></h2>`;
  if (mapped.length === 0) return `<section>${head}<p>No appearance maps a colour yet.</p></section>`;
  const blocks = mapped.map((a) => {
    const entries = Object.entries(p.appearances[a]!).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    const rows = entries.map(([token, slot]) => {
      const c = slots.get(slot);
      const hex = c ? colorHex(representativeValue(c)) : null;
      const from = c ? ` from ${filesOf(c.members)}` : ' (not a palette slot of this proposal)';
      return `<li>${swatch(hex)}<code>${t(token)}</code> → <code>${t(slot)}</code>${from}</li>`;
    });
    return `<h3>${t(a)} <span class="count">${count(entries.length, 'mapping', 'mappings')}</span></h3><ul>${rows.join('')}</ul>`;
  });
  return `<section>${head}${blocks.join('')}</section>`;
}

function unparsedSection(p: Proposal): string {
  const head = `<h2>Unparsed <span class="count">${count(p.unparsed.length, 'value', 'values')}</span></h2>`;
  if (p.unparsed.length === 0) return `<section>${head}<p>Every value was read.</p></section>`;
  const rows = p.unparsed.map((m) => `<li><code>${t(m.value)}</code> ${t(m.type)}${m.name !== undefined ? ` <code>${t(m.name)}</code>` : ''} ${where(m)}</li>`);
  return `<section>${head}<p class="files">From ${filesOf(p.unparsed)}</p><ul>${rows.join('')}</ul></section>`;
}

function requiredSection(p: Proposal, platforms: readonly Platform[]): string {
  const names = unmappedRequired(p, platforms);
  const head = '<h2>Required standard names not mapped yet</h2>';
  if (names.length === 0) return `<section>${head}<p>All required standard names are mapped.</p></section>`;
  const rows = names.map((n) => `<li><code>${t(n)}</code> ${t(standardPurpose(n) ?? '')}</li>`);
  return `<section>${head}<ul>${rows.join('')}</ul></section>`;
}

const STYLE = [
  'body{font:15px/1.5 system-ui,sans-serif;margin:2rem;max-width:72rem;color:#101219;background:#ffffff}',
  'h2{margin-top:2rem;border-bottom:1px solid #cfd3e3}',
  '.count,.meta,.id,.names,.files{color:#555c76;font-size:13px}',
  'ul{list-style:none;padding:0}',
  '.cluster{margin:0.75rem 0;padding:0.5rem;border:1px solid #cfd3e3}',
  '.swatch{display:inline-block;width:2rem;height:2rem;margin-right:0.5rem;vertical-align:middle;border:1px solid #7d84a0}',
  '.bar{display:inline-block;height:0.75rem;margin-right:0.5rem;background:#555c76;vertical-align:middle}',
  '.font{display:block;font-size:20px}',
  '.name{font-weight:600}',
  '.standard{color:#1d6b3a}',
  '.members{font-size:13px;margin-top:0.25rem}',
].join('\n');

/** The heading of what adopt --propose asks the developer to decide (review codex-1 F07), on the terminal and the page. */
export const REVIEW_HEADING = 'Review before adopt --import';

function reviewSection(review: readonly string[]): string {
  if (review.length === 0) return '';
  return `<section><h2>${REVIEW_HEADING}</h2><ul>${review.map((r) => `<li>${t(r)}</li>`).join('')}</ul></section>`;
}

/** The approval page for a proposal; `platforms` are the scanned platforms, `review` what proposeAgain reported. */
export function renderApprovalPage(p: Proposal, platforms: readonly Platform[], review: readonly string[] = []): string {
  const title = p.name === null ? 'Token proposal' : `Token proposal: ${p.name}`;
  const intro = [
    `<p>Brand: ${p.brand === null ? 'not set yet' : `<code>${t(p.brand)}</code>`}. Platforms: ${platforms.length === 0 ? 'none' : t(platforms.join(', '))}.</p>`,
    `<p>Every value below was read from the project, except in a cluster marked "added by hand". Name, tier and approve each cluster, or skip it, in the proposal file; map semantic colours to palette slots per appearance there too.</p>`,
  ].join('');
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${t(title)}</title>`,
    `<style>\n${STYLE}\n</style>`,
    '</head>',
    '<body>',
    `<h1>${t(title)}</h1>`,
    intro,
    reviewSection(review),
    ...PROPOSAL_SECTIONS.map((s) => section(p, s)),
    appearancesSection(p),
    unparsedSection(p),
    requiredSection(p, platforms),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
