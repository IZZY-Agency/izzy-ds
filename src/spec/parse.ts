import { posix } from 'node:path';
import { YAMLParseError, parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { REASON } from '../check/baseline.js';
import { isValidTokenName } from '../core/names.js';
import { isRepoPath } from '../core/safe-fs.js';
import type { RenderedException, Spec } from '../core/seams.js';
import type { Platform } from '../core/types.js';

export const SPEC_FORMATS = { component: 'izzy-ds/component@1', pattern: 'izzy-ds/pattern@1' } as const;
export const REQUIRED_SECTIONS = [
  'Purpose',
  'Anatomy',
  'Variants and states',
  'Accessibility',
  'Internationalisation',
  'Platform mapping',
  "Do's and don'ts",
] as const;
export const FIXTURE_KINDS = ['pseudo-long', 'pseudo-rtl', 'real-locales', 'largest-text', 'dark', 'edge-inputs'] as const;
export const SPEC_NAME = /^[A-Z][A-Za-z0-9]*$/;

export class SpecError extends Error {
  readonly file: string;
  readonly field: string;
  readonly line?: number;
  constructor(file: string, field: string, message: string, line?: number) {
    super(message);
    this.name = 'SpecError';
    this.file = file;
    this.field = field;
    if (line !== undefined) this.line = line;
  }
}

export function kebabName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

const PLATFORMS = ['web', 'ios', 'android'] as const;
const MIN_TARGET_UNIT: Record<Platform, string> = { web: 'px', ios: 'pt', android: 'dp' };

const unique = (items: readonly string[]): boolean => new Set(items).size === items.length;
const platformEnum = z.enum(PLATFORMS);
const specName = z.string().regex(SPEC_NAME, 'must be PascalCase, like Button');

// A configuration selector as the check prints a configuration (`brand,appearance,direction,textSize,locale`), any field `*`.
const CONFIG_FIELD = /^[^,\s*]+$/;
export function isConfigSelector(s: string): boolean {
  const parts = s.split(',');
  if (parts.length !== 5) return false;
  const [brand, appearance, direction, textSize, locale] = parts as [string, string, string, string, string];
  const free = (v: string) => v === '*' || CONFIG_FIELD.test(v);
  return free(brand) && free(appearance) && ['*', 'ltr', 'rtl'].includes(direction) && ['*', 'default', 'largest'].includes(textSize) && free(locale);
}
// An https link that parses as a URL with a host (a port out of range or no host doesn't), or a repo path.
function isHttpsLink(s: string): boolean {
  if (!/^https:\/\/\S+$/.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname !== '';
  } catch {
    return false;
  }
}
const isEvidence = (s: string): boolean => isHttpsLink(s) || isRepoPath(s);

const renderedExceptionSchema = z.strictObject({
  platform: platformEnum,
  rule: z.string().regex(/^(web|ios|android)\/\S+$/, 'must be a rule id as the check prints it, like web/axe/color-contrast'),
  states: z.array(z.string().min(1)).min(1, 'list the states it covers').refine(unique, 'states must be unique'),
  configurations: z.union([
    z.literal('all'),
    z
      .array(z.string().refine(isConfigSelector, 'must be brand,appearance,direction,textSize,locale as the check prints it; any field may be *'))
      .min(1, 'list the configurations it covers, or write all')
      .refine(unique, 'configurations must be unique'),
  ]),
  elements: z.union([
    z.literal('all'),
    z.array(z.string().min(1, 'an element must not be empty')).min(1, 'list the elements it covers, or write all').refine(unique, 'elements must be unique'),
  ]),
  reason: z.string().regex(REASON, 'must be "<who decided>: <why>" on one line'),
  evidence: z
    .array(z.string().refine(isEvidence, 'must be an https:// link or a repo-relative POSIX path'))
    .min(1, 'needs at least one piece of evidence: an https:// link or a repo path')
    .refine(unique, 'evidence must be unique'),
  'review-by': z.iso.date('must be a YYYY-MM-DD date').optional(),
});

const frontmatterSchema = z
  .strictObject({
    spec: z.enum([SPEC_FORMATS.component, SPEC_FORMATS.pattern]),
    name: specName,
    status: z.enum(['draft', 'stable', 'deprecated']),
    platforms: z
      .array(platformEnum)
      .min(1, 'needs at least one platform')
      .refine(unique, 'platforms must be unique'),
    'built-from': z.array(specName).refine(unique, 'built-from entries must be unique').default([]),
    tokens: z.partialRecord(
      platformEnum,
      z
        .array(z.string().refine(isValidTokenName, 'not a valid token name'))
        .refine(unique, 'token names must be unique'),
    ),
    states: z
      .array(z.string().regex(/^[a-z][a-z0-9-]*$/, 'must be lower-case, like default or focus-visible'))
      .min(1, 'needs at least one state')
      .refine(unique, 'states must be unique'),
    a11y: z
      .strictObject({
        role: z.string().min(1, 'role must not be empty').optional(),
        'min-target': z
          .partialRecord(platformEnum, z.string().regex(/^\d+(\.\d+)?(px|pt|dp)$/, 'must look like 24px, 44pt or 48dp'))
          .optional(),
      })
      .optional(),
    i18n: z.strictObject({
      expansion: z.string().regex(/^\d{1,3}%$/, 'must be a percentage like 40%'),
      rtl: z.string().min(1, 'rtl must say what flips in right-to-left'),
    }),
    implementations: z.partialRecord(
      platformEnum,
      z.string().refine(isRepoPath, 'must be a repo-relative POSIX path with no empty, . or .. segment'),
    ),
    fixtures: z.array(z.enum(FIXTURE_KINDS)).refine(unique, 'fixtures must be unique').default([]),
    'rendered-exceptions': z.array(renderedExceptionSchema).min(1, 'write at least one exception, or leave the key out').optional(),
  })
  .superRefine((fm, ctx) => {
    const listed = new Set<string>(fm.platforms);
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    const isPattern = fm.spec === SPEC_FORMATS.pattern;
    if (isPattern && fm['built-from'].length === 0) issue(['built-from'], 'a pattern must list the components it composes');
    for (const p of PLATFORMS) {
      const t = fm.tokens[p];
      if (listed.has(p) && t === undefined) issue(['tokens', p], `missing token list for platform ${p} (use [] for none)`);
      if (!listed.has(p) && t !== undefined) issue(['tokens', p], `platform ${p} is not in platforms`);
      const impl = fm.implementations[p];
      if (listed.has(p) && impl === undefined) issue(['implementations', p], `missing implementation for platform ${p}`);
      if (!listed.has(p) && impl !== undefined) issue(['implementations', p], `platform ${p} is not in platforms`);
      const target = fm.a11y?.['min-target']?.[p];
      if (target !== undefined) {
        if (!listed.has(p)) issue(['a11y', 'min-target', p], `platform ${p} is not in platforms`);
        else if (!target.endsWith(MIN_TARGET_UNIT[p])) {
          issue(['a11y', 'min-target', p], `${p} uses ${MIN_TARGET_UNIT[p]}, not ${target.replace(/^[\d.]+/, '')}`);
        }
      }
    }
    // an entry the same as an earlier one, lists in any order, is a format error at the repeat (review finding 6 of #160)
    const seen = new Map<string, number>();
    (fm['rendered-exceptions'] ?? []).forEach((e, i) => {
      const at = ['rendered-exceptions', i];
      const set = (v: 'all' | string[]) => (v === 'all' ? v : [...v].sort());
      const key = JSON.stringify([e.platform, e.rule, set(e.states), set(e.configurations), set(e.elements), e.reason, set(e.evidence), e['review-by'] ?? null]);
      const first = seen.get(key);
      if (first !== undefined) issue(at, `repeats rendered-exceptions[${first}]: merge them, or narrow one`);
      else seen.set(key, i);
      if (!listed.has(e.platform)) issue([...at, 'platform'], `platform ${e.platform} is not in platforms`);
      if (!e.rule.startsWith(`${e.platform}/`)) issue([...at, 'rule'], `a ${e.platform} exception covers only ${e.platform}/ rules, not ${e.rule}`);
      e.states.forEach((s, j) => {
        if (!fm.states.includes(s)) issue([...at, 'states', j], `${s} is not one of this spec's states`);
      });
    });
    const role = fm.a11y?.role;
    if (isPattern && role !== undefined) issue(['a11y', 'role'], 'a pattern has no role');
    if (!isPattern && role === undefined) issue(['a11y', 'role'], 'a component needs an a11y role');
  });

type Frontmatter = z.infer<typeof frontmatterSchema>;

function fieldOf(issue: z.core.$ZodIssue): string {
  const path = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0] ?? ''] : issue.path;
  const field = path.map(String).join('.');
  return field === '' ? '(root)' : field;
}

/** Splits `---` frontmatter from the body; throws when it is missing or unclosed. */
function splitFrontmatter(lines: string[], file: string): { fm: string; body: string[] } {
  if (lines[0] !== '---') throw new SpecError(file, '(frontmatter)', 'a spec must start with a --- frontmatter line', 1);
  const end = lines.indexOf('---', 1);
  if (end === -1) throw new SpecError(file, '(frontmatter)', 'the frontmatter is not closed by a --- line', 1);
  return { fm: lines.slice(1, end).join('\n'), body: lines.slice(end + 1) };
}

const PLACEHOLDER = /__[A-Z][A-Z_]*__/;

/** Dotted field of the first string value that still looks like a template placeholder. */
function findPlaceholder(value: unknown, path: string[]): string | null {
  if (typeof value === 'string') return PLACEHOLDER.test(value) ? path.join('.') : null;
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const hit = findPlaceholder(v, [...path, String(i)]);
      if (hit) return hit;
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = findPlaceholder(v, [...path, k]);
      if (hit) return hit;
    }
  }
  return null;
}

function parseFrontmatter(fm: string, file: string): unknown {
  try {
    return parseYaml(fm, { maxAliasCount: 0, uniqueKeys: true, prettyErrors: true }) as unknown;
  } catch (err) {
    if (err instanceof YAMLParseError) {
      const first = (err.message.split('\n')[0] ?? err.message).replace(/ at line \d+, column \d+:?$/, '');
      throw new SpecError(file, '(frontmatter)', first, (err.linePos?.[0]?.line ?? 0) + 1);
    }
    if (err instanceof Error && /alias/i.test(err.message)) {
      throw new SpecError(file, '(frontmatter)', 'YAML aliases are not allowed in a spec');
    }
    throw err;
  }
}

interface Heading {
  title: string;
  line: number;
  level: 1 | 2;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,2})[ \t]+(.*?)[ \t]*$/;

const normalise = (title: string): string =>
  title.replace(/[ \t]+#+$/, '').trim().replace(/’/g, "'").toLowerCase();

/** Level 1 and 2 ATX headings outside fenced code. */
function scanHeadings(body: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: { char: string; length: number } | null = null;
  let inComment = false;
  body.forEach((text, line) => {
    if (inComment) {
      const close = text.indexOf('-->');
      if (close === -1) return;
      // the comment closes here; a new one may open later on the same line (`--> x <!-- y`)
      const rest = text.slice(close + 3);
      const open = rest.lastIndexOf('<!--');
      inComment = open !== -1 && !rest.includes('-->', open + 4);
      return;
    }
    if (fence) {
      const close = new RegExp(`^ {0,3}\\${fence.char}{${fence.length},}[ \\t]*$`);
      if (close.test(text)) fence = null;
      return;
    }
    const open = FENCE_OPEN.exec(text);
    if (open) {
      const run = open[1] as string;
      fence = { char: run.charAt(0), length: run.length };
      return;
    }
    const h = HEADING.exec(text);
    if (h) headings.push({ title: normalise(h[2] as string), line, level: (h[1] as string).length as 1 | 2 });
    // a comment opened on this line and not closed on it runs on to later lines
    const lastOpen = text.lastIndexOf('<!--');
    if (lastOpen !== -1 && !text.includes('-->', lastOpen + 4)) inComment = true;
  });
  return headings;
}

const stripComments = (text: string): string => text.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, word: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(word)}(?![A-Za-z0-9_-])`, 'i').test(text);

function checkBody(body: string[], fm: Frontmatter, file: string): void {
  const headings = scanHeadings(body);
  const required = REQUIRED_SECTIONS.map((s) => normalise(s));
  const occurrences = required.map((title) => headings.filter((h) => h.level === 2 && h.title === title));

  // Rule 1: structure
  const outOfOrder = new Set<number>();
  let highest = -1;
  const firsts = occurrences
    .map((occ, index) => ({ index, line: occ[0]?.line }))
    .filter((f): f is { index: number; line: number } => f.line !== undefined)
    .sort((a, b) => a.line - b.line);
  for (const f of firsts) {
    if (f.index < highest) outOfOrder.add(f.index);
    highest = Math.max(highest, f.index);
  }
  const structure: string[] = [];
  REQUIRED_SECTIONS.forEach((name, i) => {
    const occ = occurrences[i] ?? [];
    if (occ.length === 0) structure.push(`missing: ${name}`);
    for (let n = 1; n < occ.length; n++) structure.push(`duplicate: ${name}`);
    if (outOfOrder.has(i)) structure.push(`out of order: ${name}`);
  });
  if (structure.length > 0) throw new SpecError(file, 'sections', structure.join('; '));

  // Section text: from the heading to the next level 1 or 2 heading, comments stripped
  const textOf = (i: number): string => {
    const start = (occurrences[i]?.[0] as Heading).line;
    const next = headings.find((h) => h.line > start);
    return stripComments(body.slice(start + 1, next ? next.line : body.length).join('\n'));
  };
  const texts = REQUIRED_SECTIONS.map((_, i) => textOf(i));

  // Rule 2: content
  const empty = REQUIRED_SECTIONS.filter((_, i) => (texts[i] as string).trim() === '').map((s) => `empty: ${s}`);
  if (empty.length > 0) throw new SpecError(file, 'sections', empty.join('; '));

  // Rule 3: mentions (Anatomy first, then Variants and states, as in the document)
  const missing = [
    ...fm['built-from'].filter((n) => !mentions(texts[1] as string, n)),
    ...fm.states.filter((s) => !mentions(texts[2] as string, s)),
  ].map((w) => `doesn't mention: ${w}`);
  if (missing.length > 0) throw new SpecError(file, 'sections', missing.join('; '));
}

/** A spec format tag's shape, `izzy-ds/<kind>@<n>`: parseSpec refuses a tag of this shape that isn't one of SPEC_FORMATS. */
export const SPEC_FORMAT_TAG = /^izzy-ds\/[a-z-]+@\d+$/;

/**
 * A spec's frontmatter as parseSpec reads it, and the body after it. Throws SpecError for a missing or unclosed
 * frontmatter block, YAML that doesn't parse, an alias, or a value that isn't a mapping (shared with migrate, Plan 3 Task 15).
 */
export function readSpecFrontmatter(text: string, file: string): { raw: Record<string, unknown>; body: string[] } {
  const lines = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  const { fm: fmText, body } = splitFrontmatter(lines, file);
  const raw = parseFrontmatter(fmText, file);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SpecError(file, '(frontmatter)', 'the frontmatter must be a YAML mapping');
  }
  return { raw: raw as Record<string, unknown>, body };
}

export function parseSpec(text: string, file: string): Spec {
  const { raw, body } = readSpecFrontmatter(text, file);
  const format = (raw as Record<string, unknown>).spec;
  if (
    typeof format === 'string' &&
    SPEC_FORMAT_TAG.test(format) &&
    format !== SPEC_FORMATS.component &&
    format !== SPEC_FORMATS.pattern
  ) {
    // PR #37 review G06: the message says which formats this version reads and names no command. Plan 3 Task 15 kept it
    // so: format 1 is the first, so no format refused today is one `migrate` can migrate (it refuses a newer one too).
    // The message is the finding's snippet too (check/run.ts specFileUnits), so it holds no command prefix.
    throw new SpecError(file, 'spec', `unsupported spec format ${format}; this version of izzy-ds reads ${SPEC_FORMATS.component} and ${SPEC_FORMATS.pattern}`);
  }

  const placeholder = findPlaceholder(raw, []);
  if (placeholder !== null) throw new SpecError(file, placeholder, 'template placeholder not replaced');

  const parsed = frontmatterSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0] as z.core.$ZodIssue;
    throw new SpecError(file, fieldOf(first), first.message);
  }
  const fm = parsed.data;
  const expectedFile = `${kebabName(fm.name)}.md`;
  if (posix.basename(file) !== expectedFile) {
    throw new SpecError(file, 'name', `name ${fm.name} needs the file ${expectedFile}, found ${posix.basename(file)}`);
  }

  checkBody(body, fm, file);

  const a11y: NonNullable<Spec['a11y']> = {};
  if (fm.a11y?.role !== undefined) a11y.role = fm.a11y.role;
  if (fm.a11y?.['min-target'] !== undefined) a11y.minTarget = fm.a11y['min-target'];
  const exceptions = fm['rendered-exceptions']?.map(
    ({ 'review-by': reviewBy, ...e }): RenderedException => ({ ...e, ...(reviewBy !== undefined ? { reviewBy } : {}) }),
  );
  return {
    kind: fm.spec === SPEC_FORMATS.component ? 'component' : 'pattern',
    name: fm.name,
    status: fm.status,
    platforms: fm.platforms,
    builtFrom: fm['built-from'],
    tokens: fm.tokens as Spec['tokens'],
    states: fm.states,
    ...(fm.a11y ? { a11y } : {}),
    i18n: fm.i18n,
    implementations: fm.implementations as Spec['implementations'],
    fixtures: fm.fixtures,
    file,
    ...(exceptions ? { renderedExceptions: exceptions } : {}),
  };
}
