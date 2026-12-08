// The foundations scaffold (spec §6.1, §9.1 step 4; Plan 3 Task 12): one project-owned specs/foundations/<f>.md per
// foundation, from the package's templates/foundations/<f>.md, naming the standard tokens (Plan 0) the foundation
// covers. It never carries a value: the values are designed with the developer and written in the token source.
import path from 'node:path';
import type { Config } from '../core/config.js';
import { markdownInline } from '../core/escape.js';
import { packageRoot } from '../core/package-root.js';
import { readTextSafe } from '../core/safe-fs.js';
import { STANDARD_GROUPS, STANDARD_TOKENS, type StandardGroup, type StandardToken } from '../core/standard-tokens.js';
import type { Platform } from '../core/types.js';
import type { ApplyStep } from './plan/types.js';
import { pathExists } from './errno.js';

export const FOUNDATIONS = ['color', 'typography', 'spacing', 'motion', 'elevation', 'accessibility', 'i18n'] as const; // spec §6.1
export type Foundation = (typeof FOUNDATIONS)[number];

/** The token-name prefixes each foundation lists, matched by whole segments; the first foundation in FOUNDATIONS order wins. */
export const FOUNDATION_PREFIXES: Record<Foundation, readonly string[]> = {
  color: ['color'],
  typography: ['typography'],
  spacing: ['space', 'radius', 'size.control', 'size.nav'],
  motion: ['motion'],
  elevation: [],
  accessibility: ['focus', 'size.target'],
  i18n: [],
};

export const FOUNDATIONS_DIR = 'specs/foundations';
const TEMPLATE_DIR = 'templates/foundations';
const MARKER_LINE = '<!-- izzy-ds:standard-tokens -->';
const NONE = 'No standard tokens for this foundation; list the project\'s own here.';

// `name` starts with `prefix` as whole dot-separated segments (`size.target.web` under `size.target`, `spacer` not under `space`).
const underPrefix = (name: string, prefix: string) => name === prefix || name.startsWith(`${prefix}.`);

/** The foundation a standard name (or group prefix) belongs to, or null when no foundation's prefix matches it. */
export function foundationOf(name: string): Foundation | null {
  return FOUNDATIONS.find((f) => FOUNDATION_PREFIXES[f].some((p) => underPrefix(name, p))) ?? null;
}

/** The STANDARD_TOKENS `f` lists, in their Plan 0 order; `size.target.<p>` only for `p` in `outputs`. */
export function standardTokensFor(f: Foundation, outputs: readonly Platform[]): StandardToken[] {
  return STANDARD_TOKENS.filter((t) => foundationOf(t.name) === f && (t.platform === undefined || outputs.includes(t.platform)));
}

/** The STANDARD_GROUPS whose prefix belongs to `f`, in their Plan 0 order. */
export function standardGroupsFor(f: Foundation): StandardGroup[] {
  return STANDARD_GROUPS.filter((g) => foundationOf(g.prefix) === f);
}

/**
 * A standard token's purpose as one line of Markdown (example finding 4). The purposes are the kit's own text and name
 * other tokens in code spans, so a paired code span stays a code span; everything else is escaped as markdownInline
 * escapes it (an unpaired backtick too). The spans are set aside under private-use placeholders, which markdownInline
 * leaves as they are, and put back after it.
 */
export function purposeMarkdown(purpose: string): string {
  const parts = purpose.split('`');
  if (parts.length < 3 || purpose.includes('\uE000') || purpose.includes('\uE001')) return markdownInline(purpose);
  const spans: string[] = [];
  let text = '';
  parts.forEach((part, i) => {
    const paired = i % 2 === 1 && i < parts.length - (parts.length % 2 === 0 ? 1 : 0);
    if (!paired) text += i % 2 === 1 ? `\`${part}` : part;
    else text += `\uE000${spans.push(`\`${part.replace(/\s+/g, ' ')}\``) - 1}\uE001`;
  });
  return markdownInline(text).replace(/\uE000(\d+)\uE001/g, (_, n: string) => spans[Number(n)]!);
}

/** The text of specs/foundations/<f>.md: the template with its marker line replaced by the standard-token lines. */
export function renderFoundation(template: string, f: Foundation, outputs: readonly Platform[]): string {
  const tokens = standardTokensFor(f, outputs);
  const lines = tokens.map((t) => `- \`${t.name}\` (${t.type}, ${t.required ? 'required' : 'optional'}): ${purposeMarkdown(t.purpose)}`);
  if (lines.length === 0) lines.push(NONE);
  const groups = standardGroupsFor(f);
  if (groups.length > 0) {
    lines.push(
      '',
      `Open groups, where the prefix, its separator and any one more segment make a standard name: ${groups.map((g) => `\`${g.prefix}${g.separator}*\``).join(', ')}.`,
    );
  }
  const eol = template.includes('\r\n') ? '\r\n' : '\n';
  const at = template.split(/\r?\n/).findIndex((l) => l.trim() === MARKER_LINE);
  if (at === -1) throw new Error(`the foundations template for ${f} has no ${MARKER_LINE} line`);
  const all = template.split(/\r?\n/);
  return [...all.slice(0, at), ...lines, ...all.slice(at + 1)].join(eol);
}


/**
 * A project-owned `create` of specs/foundations/<f>.md for each foundation whose file is absent; an existing file (or
 * anything else at that path) is left out of the plan, not reported. `pkgRoot` defaults to Plan 0's packageRoot().
 */
export async function foundationSteps(root: string, config: Config, pkgRoot: string = packageRoot()): Promise<ApplyStep[]> {
  const steps: ApplyStep[] = [];
  for (const f of FOUNDATIONS) {
    const rel = `${FOUNDATIONS_DIR}/${f}.md`;
    if (await pathExists(path.join(root, ...rel.split('/')))) continue;
    const template = await readTextSafe(pkgRoot, `${TEMPLATE_DIR}/${f}.md`);
    steps.push({ kind: 'create', path: rel, contents: renderFoundation(template, f, config.outputs), owner: 'project' });
  }
  return steps;
}
