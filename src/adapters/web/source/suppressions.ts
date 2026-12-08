// Inline suppression markers (Plan 4 Task 4, spec §7.5). Every tool runs with its own markers off; izzy-ds finds the
// markers itself and reports each finding they would have hidden, with the marker and its reason. Never honoured.
import { Parser } from 'htmlparser2';
import type { Finding } from '../../../core/types.js';
import { lineOf, lineStarts } from './lines.js';

export interface Suppression {
  marker: string;
  rules: '*' | string[];
  from: number; // inclusive lines
  to: number;
  reason?: string;
}

/**
 * A comment that may hold a marker: its text without delimiters, where it starts, its lines, and which markers it can
 * carry. Only an HTML comment carries postcss-html's directives.
 */
export interface MarkerComment {
  body: string;
  offset: number;
  startLine: number;
  endLine: number;
  reads: 'tools' | 'postcss' | 'both';
  block?: true; // a `/* */` comment: only one can be an ESLint config comment
}

type Tool = 'stylelint' | 'eslint' | 'impeccable' | 'postcss';
type Command = 'disable' | 'disable-line' | 'disable-next-line' | 'enable' | 'ignore';

// Block, HTML and line comments. A `//` counts only at a line start or after whitespace, `;`, `{` or `}`, so a URL
// (`https://`, `url(//cdn)`) is not a comment. An unclosed block or HTML comment runs to the end of the text.
const COMMENT = /\/\*([\s\S]*?)(?:\*\/|$)|<!--([\s\S]*?)(?:-->|$)|(?<=^|[\s;{}])\/\/([^\n]*)/g;
// stylelint, ESLint and impeccable: the marker starts the comment and ends at whitespace or the comment's end.
const TOOL_MARKER = /^(stylelint|eslint|impeccable)-(disable-next-line|disable-line|disable|enable)(?=\s|$)([\s\S]*)$/;
// postcss-html 2.0.0 (lib/html/extract-styles.js) reads the first such word in an HTML comment.
const POSTCSS_DIRECTIVE = /(?:^|\s+)postcss-(\w+)(?:\s+|$)/i;
// The reason follows ` -- ` (stylelint, ESLint: `\s-{2,}\s`); impeccable also takes `: ` (impeccable 4.7.0 detect --help).
const REASON = { lint: /\s-{2,}\s/, impeccable: /\s-{2,}\s|:/ };

// An ESLint config comment, `/* eslint eqeqeq: "off", curly: 2 */`: a block comment whose text starts with `eslint` and
// whitespace. ESLint reads it unless inline config is off, and a rule it sets to "off" or 0 is off for the whole file.
const ESLINT_CONFIG = /^eslint\s+([\s\S]*)$/;
// A severity that turns a rule off: off, "off", 'off' or 0 (ESLint's severities are lowercase).
const OFF = /^(?:0|(["']?)off\1)$/;

// `text` split at the commas outside brackets, braces and quotes.
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote !== null) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

// The rules an ESLint config comment's text turns off: `rule: off`, `rule: 0`, `rule: ["off", …]`, `rule: [0, …]`.
// Its description (after ` -- `) is dropped, so the marker never carries a reason.
function rulesTurnedOff(config: string): string[] {
  const sep = REASON.lint.exec(config);
  const off: string[] = [];
  for (const entry of splitTopLevel(sep === null ? config : config.slice(0, sep.index))) {
    const colon = entry.indexOf(':');
    if (colon === -1) continue;
    const name = entry.slice(0, colon).trim().replace(/^(["'])(.*)\1$/, '$2');
    let value = entry.slice(colon + 1).trim();
    if (value.startsWith('[') && value.endsWith(']')) value = splitTopLevel(value.slice(1, -1))[0] ?? '';
    if (/^[^\s:]+$/.test(name) && OFF.test(value) && !off.includes(name)) off.push(name);
  }
  return off;
}

interface Open {
  tool: Tool;
  marker: string;
  rules: '*' | string[];
  from: number;
  reason?: string;
}

function parseRules(text: string): '*' | string[] {
  const rules = text.split(',').map((r) => r.trim()).filter((r) => r !== '');
  return rules.length === 0 || rules.includes('*') ? '*' : rules;
}

const withReason = <T extends object>(x: T, reason: string | undefined): T & { reason?: string } =>
  reason === undefined || reason === '' ? x : { ...x, reason };

// The marker a comment holds, if any.
function markerOf(c: MarkerComment): { tool: Tool; command: Command; rules: '*' | string[]; reason?: string } | null {
  const directive = c.reads === 'tools' ? undefined : POSTCSS_DIRECTIVE.exec(c.body)?.[1]?.toLowerCase();
  if (directive === 'ignore' || directive === 'disable' || directive === 'enable') return { tool: 'postcss', command: directive, rules: '*' };
  if (c.reads === 'postcss') return null;
  const t = TOOL_MARKER.exec(c.body);
  if (t === null) return null;
  const tool = t[1] as Tool;
  const command = t[2] as Command;
  if (tool === 'impeccable' && command === 'enable') return null; // impeccable has no enable marker
  const rest = t[3]!;
  const sep = (tool === 'impeccable' ? REASON.impeccable : REASON.lint).exec(rest);
  const rules = parseRules(sep === null ? rest : rest.slice(0, sep.index));
  return withReason({ tool, command, rules }, sep === null ? undefined : rest.slice(sep.index + sep[0].length).trim());
}

/**
 * The suppressions a file's marker comments make, as the lines they cover; `lastLine` ends a disable with no enable.
 * An ESLint config comment that turns rules off (`/* eslint jsx-a11y/alt-text: off *\/`, a block comment only) covers
 * the whole file for those rules, as `eslint-config-comment`, and never has a reason: the finding is attributed to it
 * and still fails. `postcss-ignore` covers only the next line, although postcss-html skips the whole next element, so a
 * finding further into that element (a multi-line `<style>` block) is reported without the marker.
 */
export function suppressionsOf(comments: readonly MarkerComment[], lastLine: number): Suppression[] {
  const out: Suppression[] = [];
  const open: Open[] = [];
  const close = (o: Open, to: number) => out.push(withReason({ marker: o.marker, rules: o.rules, from: o.from, to }, o.reason));

  for (const c of [...comments].sort((a, b) => a.offset - b.offset)) {
    // An ESLint config comment is a real block comment ESLint (or stylelint) reads: never an HTML or a line comment.
    const config = c.block === true && c.reads !== 'postcss' ? ESLINT_CONFIG.exec(c.body) : null;
    if (config !== null) {
      const off = rulesTurnedOff(config[1]!);
      if (off.length > 0) out.push({ marker: 'eslint-config-comment', rules: off, from: 1, to: lastLine });
      continue;
    }
    const m = markerOf(c);
    if (m === null) continue;
    const { tool, command, rules, reason } = m;
    const marker = `${tool}-${command}`;
    if (command === 'disable-line') {
      out.push(withReason({ marker, rules, from: c.startLine, to: c.startLine }, reason));
    } else if (command === 'disable-next-line' || command === 'ignore') {
      out.push(withReason({ marker, rules, from: c.endLine + 1, to: c.endLine + 1 }, reason));
    } else if (command === 'disable' && tool === 'impeccable') {
      out.push(withReason({ marker, rules, from: 1, to: lastLine }, reason)); // impeccable-disable covers the whole file
    } else if (command === 'disable') {
      open.push(withReason({ tool, marker, rules, from: c.startLine }, reason));
    } else {
      // enable: ends what it names. An enable naming some rules ends an all-rules disable outright, so a finding the
      // tool would report again is never shown as suppressed.
      for (let i = open.length - 1; i >= 0; i--) {
        const o = open[i]!;
        if (o.tool !== tool) continue;
        if (rules === '*' || o.rules === '*') {
          close(o, c.startLine);
          open.splice(i, 1);
          continue;
        }
        const ended = o.rules.filter((r) => rules.includes(r));
        if (ended.length === 0) continue;
        close({ ...o, rules: ended }, c.startLine);
        const kept = o.rules.filter((r) => !rules.includes(r));
        if (kept.length === 0) open.splice(i, 1);
        else open[i] = { ...o, rules: kept };
      }
    }
  }
  for (const o of open) close(o, lastLine);
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** A comment's MarkerComment, from where it starts and how long it is in the text whose line starts are `starts`. */
export const commentAt = (starts: readonly number[], index: number, length: number, body: string, reads: MarkerComment['reads'], block = false): MarkerComment => ({
  body: body.trim(),
  offset: index,
  startLine: lineOf(starts, index),
  endLine: lineOf(starts, index + Math.max(length - 1, 0)),
  reads,
  ...(block ? { block: true as const } : {}),
});

// Astro frontmatter is code, not markup: blanked, keeping offsets and line breaks.
export const blankFrontmatter = (text: string) => text.replace(/^(\s*---\r?\n[\s\S]*?\r?\n---)/, (block) => block.replace(/[^\n]/g, ' '));

/**
 * The HTML comments of a markup file, read for postcss-html's directives only (stylelint never sees them). They are
 * found as postcss-html finds them, with htmlparser2, which leaves `<script>` and `<style>` text alone: a directive in a
 * script string or template literal is not a comment.
 */
export function htmlComments(text: string, starts: readonly number[] = lineStarts(text), astro = false): MarkerComment[] {
  const out: MarkerComment[] = [];
  const parser = new Parser({
    oncomment(data) {
      out.push(commentAt(starts, parser.startIndex, parser.endIndex - parser.startIndex + 1, data, 'postcss'));
    },
  });
  parser.write(astro ? blankFrontmatter(text) : text);
  parser.end();
  return out;
}

/**
 * Every suppression marker in a text, read from its block, line and HTML comments whatever the language (the ESLint
 * and impeccable runners). The stylelint runner reads its markers from the parsed style roots instead.
 */
export function findSuppressions(text: string): Suppression[] {
  const starts = lineStarts(text);
  const comments = [...text.matchAll(COMMENT)].map((m) =>
    commentAt(starts, m.index, m[0].length, m[1] ?? m[2] ?? m[3] ?? '', m[2] !== undefined ? 'both' : 'tools', m[1] !== undefined));
  return suppressionsOf(comments, starts.length);
}

/** `text` with postcss-html's `postcss-ignore` and `postcss-disable` comments defused: same length, same line breaks. */
export function neutralisePostcssMarkers(text: string): string {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/(postcss)-(?=(?:ignore|disable)\b)/gi, '$1_'));
}

// The tool a finding comes from and its rule id in that tool. `web/<tool>/<rule>` → `<rule>`; an izzy-ds rule
// `web/<name>` → `izzy-ds/<name>` (the stylelint plugin's name for it).
function nativeOf(rule: string): { tool: string; id: string } {
  const [, second = '', ...rest] = rule.split('/');
  return rest.length > 0 ? { tool: second, id: rest.join('/') } : { tool: 'izzy-ds', id: `izzy-ds/${second}` };
}

// The finding tools each marker speaks to: postcss markers hide markup from stylelint, which runs the izzy-ds rules.
const SPEAKS_TO: Record<Tool, readonly string[]> = {
  stylelint: ['stylelint', 'izzy-ds'],
  postcss: ['stylelint', 'izzy-ds'],
  eslint: ['eslint'],
  impeccable: ['impeccable'],
};

function covers(s: Suppression, finding: { rule: string; line: number }): boolean {
  if (finding.line < s.from || finding.line > s.to) return false;
  const native = nativeOf(finding.rule);
  if (!SPEAKS_TO[s.marker.split('-')[0] as Tool]?.includes(native.tool)) return false;
  return s.rules === '*' || s.rules.includes(native.id);
}

/**
 * Sets `suppression` on each finding a marker of its file covers: its line is in range, the marker is its tool's, and
 * the marker lists `*` or the finding's rule. The nearest marker wins. A finding that already has one keeps it.
 */
export function annotate(findings: Finding[], byFile: ReadonlyMap<string, Suppression[]>): Finding[] {
  return findings.map((f) => {
    if (f.suppression !== undefined || f.file === undefined || f.line === undefined) return f;
    const line = f.line;
    let best: Suppression | undefined;
    for (const s of byFile.get(f.file) ?? []) {
      if (!covers(s, { rule: f.rule, line })) continue;
      if (best === undefined || s.from > best.from || (s.from === best.from && best.rules === '*' && s.rules !== '*')) best = s;
    }
    if (best === undefined) return f;
    return { ...f, suppression: withReason({ marker: best.marker }, best.reason) };
  });
}
