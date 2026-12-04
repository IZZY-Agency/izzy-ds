// The web adoption scan (Plan 4 Task 14; spec §9.2 step 1): what a web project holds before izzy-ds checks it. Read-only:
// - it writes nothing (no fs write API here; Plan 0's hygiene test holds every module to that);
// - it runs no project code and no package manager: it loads none of the project's packages, parsers or config files.
//   Stylesheets and `<style>` blocks are read by the kit's own reader (scan/declarations.ts), package.json files are
//   parsed as JSON, and an Astro config is only searched as text;
// - every read is contained: the walk is Plan 0's expandRepoGlobs (it never enters a symlink and keeps every path inside
//   the root) and each file is read through readTextCapped (no-follow open, a regular file only, at most the cap + 1 bytes).
// Bounded: it reads at most `maxFiles` style and markup files, each at most `maxFileBytes`, so its work is linear in what
// it reads. A file over the cap is named and skipped; past the file budget the scan stops and says its figures are
// lower bounds.
import path from 'node:path';
import valueParser, { type Node as ValueNode } from 'postcss-value-parser';
import { markdownInline } from '../../core/escape.js';
import { expandRepoGlobs } from '../../core/glob.js';
import type { DtcgType } from '../../core/names.js';
import { byCodePoint } from '../../core/order.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { readTextCapped } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { CSS_EXT, MARKUP_EXT, UNSUPPORTED_EXT, classifyProject, findWebPackageDirs, type PackageJson } from './project.js';
import { declarationsOf, styleBlocksIn, type ScannedDeclaration } from './scan/declarations.js';
import { groupOf, type Group } from './source/constrained.js';
import { lineOf, lineStarts } from './source/lines.js';
import { rawKind } from './source/value-check.js';

export interface WebScanLimits {
  maxFiles?: number; // style and markup files read
  maxFileBytes?: number; // per file
}
export const MAX_SCAN_FILES = 20_000;
export const MAX_SCAN_FILE_BYTES = 1024 * 1024;

const GROUPS: readonly Group[] = ['color', 'space', 'size', 'radius', 'typography', 'shadow', 'motion', 'border-width'];

// stylelint 17.16.0's physicalToFlowRelativeProperties (lib/reference/properties.mjs), the declarations
// `property-layout-mappings: 'flow-relative'` reports whatever their value, except inside `@page`.
const LAYOUT_MAPPED: ReadonlySet<string> = new Set([
  'margin-left', 'margin-right', 'margin-top', 'margin-bottom',
  'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
  'border-left', 'border-right', 'border-top', 'border-bottom',
  'border-left-width', 'border-right-width', 'border-top-width', 'border-bottom-width',
  'border-left-style', 'border-right-style', 'border-top-style', 'border-bottom-style',
  'border-left-color', 'border-right-color', 'border-top-color', 'border-bottom-color',
  'left', 'right', 'top', 'bottom',
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'scroll-margin-left', 'scroll-margin-right', 'scroll-margin-top', 'scroll-margin-bottom',
  'scroll-padding-left', 'scroll-padding-right', 'scroll-padding-top', 'scroll-padding-bottom',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
  'overflow-x', 'overflow-y', 'overscroll-behavior-x', 'overscroll-behavior-y',
  'contain-intrinsic-width', 'contain-intrinsic-height',
]);
// Spec §10's figure: only these four.
const PHYSICAL_MARGIN_PADDING: ReadonlySet<string> = new Set(['margin-left', 'margin-right', 'padding-left', 'padding-right']);

const TYPE_OF: Readonly<Record<NonNullable<ReturnType<typeof rawKind>>, DtcgType>> = {
  color: 'color', length: 'dimension', duration: 'duration', font: 'fontFamily', shadow: 'shadow', easing: 'cubicBezier',
};

// Accessibility test packages (spec §9.2 "existing accessibility tests"): the plan's three, and the other axe runners.
const A11Y_PACKAGES = ['jest-axe', 'vitest-axe', 'axe-core', 'cypress-axe', 'axe-playwright', 'pa11y', 'pa11y-ci', '@storybook/addon-a11y'];
const isA11yPackage = (name: string) => A11Y_PACKAGES.includes(name) || name.startsWith('@axe-core/');
// i18n libraries, besides the two classifyProject knows.
const I18N_PACKAGES = [
  '@lingui/core', 'i18next', 'react-i18next', 'next-intl', 'next-i18next', 'react-intl', 'vue-i18n', 'svelte-i18n',
  '@inlang/paraglide-js', 'astro-i18next', '@astrolicious/i18n',
];
const CATALOG_DIRS = '{i18n,locale,locales,lang,langs,translations,messages}';

const SUPPRESSION_FILES = ['.stylelintignore', '.eslintignore', 'eslint-suppressions.json', '.impeccable/config.json', '.impeccable/config.local.json'];
const INLINE_MARKERS: readonly [string, RegExp][] = [
  ['stylelint-disable', /stylelint-disable/g],
  ['eslint-disable', /eslint-disable/g],
  ['impeccable-disable', /impeccable-disable/g],
  ['postcss-ignore / postcss-disable', /postcss-(?:ignore|disable)/g],
];

// Build output and caches: generated, not the project's own source. APP_BUILD is an app's own build folder (the one
// findWebPackageDirs skips too); OUTPUT_DIR is izzy-ds's generated token output.
const APP_BUILD = 'dist';
const EXCLUDE = [
  '.git/**', `${APP_BUILD}/**`, `**/${APP_BUILD}/**`, 'build/**', '**/build/**', '.astro/**', '**/.astro/**', '.next/**', '**/.next/**',
  '.svelte-kit/**', '**/.svelte-kit/**', '.output/**', '.vercel/**', '.netlify/**', 'coverage/**', '.izzy-ds/**',
  `${OUTPUT_DIR}/**`, 'storybook-static/**', '**/storybook-static/**',
];

const extOf = (f: string) => path.posix.extname(f).toLowerCase();

export interface WebScanFacts {
  packages: { dir: string; pkg: PackageJson & { name?: string } }[];
  values: ImportedValue[];
  rawByFile: Map<string, Map<Group, number>>;
  tokenFiles: Map<string, { root: number; theme: number; other: number; preprocessor: number; unvalued: number }>;
  physicalByFile: Map<string, number>;
  layoutByProperty: Map<string, number>;
  catalogs: string[];
  astroI18n: string[]; // Astro config files whose text holds an `i18n:` key
  suppressionFiles: string[];
  markers: Map<string, number>;
  unsupportedFiles: string[];
  tooLarge: string[];
  unreadable: { file: string; reason: string }[];
  stopped: { read: number; total: number } | null;
}

/** What a web project holds, read-only and bounded (see the module comment). */
export async function collectWebScan(root: string, limits: WebScanLimits = {}): Promise<WebScanFacts> {
  const maxFiles = limits.maxFiles ?? MAX_SCAN_FILES;
  const maxFileBytes = limits.maxFileBytes ?? MAX_SCAN_FILE_BYTES;
  const facts: WebScanFacts = {
    packages: [], values: [], rawByFile: new Map(), tokenFiles: new Map(), physicalByFile: new Map(),
    layoutByProperty: new Map(), catalogs: [], astroI18n: [], suppressionFiles: [], markers: new Map(),
    unsupportedFiles: [], tooLarge: [], unreadable: [], stopped: null,
  };

  for (const dir of await findWebPackageDirs(root)) {
    const rel = dir === '.' ? 'package.json' : `${dir}/package.json`;
    const read = await readCapped(root, rel, maxFileBytes, facts);
    if (read === null) continue;
    try {
      const parsed: unknown = JSON.parse(read);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) facts.packages.push({ dir, pkg: parsed as PackageJson });
    } catch {
      facts.unreadable.push({ file: rel, reason: 'not JSON' });
    }
  }

  const styleExts = [...CSS_EXT, ...MARKUP_EXT].map((e) => e.slice(1));
  const files = await expandRepoGlobs(
    root,
    [
      `**/*.{${styleExts.join(',')}}`,
      `**/*.{${[...UNSUPPORTED_EXT].map((e) => e.slice(1)).join(',')}}`,
      `**/${CATALOG_DIRS}/**/*.{json,po,yaml,yml,ftl,properties}`,
      `${CATALOG_DIRS}/**/*.{json,po,yaml,yml,ftl,properties}`,
      'astro.config.{mjs,js,ts,mts,cjs,cts}',
      '**/astro.config.{mjs,js,ts,mts,cjs,cts}',
      ...SUPPRESSION_FILES,
      ...SUPPRESSION_FILES.map((f) => `**/${f}`),
    ],
    EXCLUDE,
  );
  const sorted = [...new Set(files)].sort(byCodePoint);
  const styled: string[] = [];
  for (const f of sorted) {
    const ext = extOf(f);
    const base = path.posix.basename(f);
    if (CSS_EXT.has(ext) || MARKUP_EXT.has(ext)) styled.push(f);
    else if (UNSUPPORTED_EXT.has(ext)) facts.unsupportedFiles.push(f);
    else if (base.startsWith('astro.config.')) {
      const text = await readCapped(root, f, maxFileBytes, facts);
      if (text !== null && /\bi18n\s*:/.test(text)) facts.astroI18n.push(f);
    } else if (SUPPRESSION_FILES.some((s) => f === s || f.endsWith(`/${s}`))) facts.suppressionFiles.push(f);
    else facts.catalogs.push(f);
  }

  const budget = styled.slice(0, maxFiles);
  if (styled.length > maxFiles) facts.stopped = { read: maxFiles, total: styled.length };
  for (const file of budget) {
    const text = await readCapped(root, file, maxFileBytes, facts);
    if (text === null) continue;
    for (const [label, re] of INLINE_MARKERS) {
      const n = text.match(re)?.length ?? 0;
      if (n > 0) facts.markers.set(label, (facts.markers.get(label) ?? 0) + n);
    }
    const ext = extOf(file);
    if (CSS_EXT.has(ext)) scanStylesheet(facts, file, declarationsOf(text, ext === '.scss' || ext === '.less'));
    else {
      const starts = lineStarts(text);
      for (const block of styleBlocksIn(text)) {
        const line = lineOf(starts, block.offset);
        scanStylesheet(facts, file, declarationsOf(block.css, block.lang === 'scss' || block.lang === 'less', line));
      }
    }
  }
  return facts;
}

async function readCapped(root: string, file: string, maxBytes: number, facts: WebScanFacts): Promise<string | null> {
  try {
    const { text, tooLarge } = await readTextCapped(root, file, maxBytes);
    if (tooLarge) {
      facts.tooLarge.push(file);
      return null;
    }
    return text;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    facts.unreadable.push({ file, reason: typeof code === 'string' ? code : err instanceof Error ? err.message : String(err) });
    return null;
  }
}

const bump = <K>(m: Map<K, number>, k: K, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

function scanStylesheet(facts: WebScanFacts, file: string, decls: readonly ScannedDeclaration[]): void {
  for (const d of decls) {
    const prop = d.prop.toLowerCase();
    if (d.prop.startsWith('--') || d.prop.startsWith('$') || (d.prop.startsWith('@') && !d.prop.startsWith('@{'))) {
      let row = facts.tokenFiles.get(file);
      if (row === undefined) facts.tokenFiles.set(file, (row = { root: 0, theme: 0, other: 0, preprocessor: 0, unvalued: 0 }));
      const kind = safeRawKind(d.value);
      if (kind === null) {
        row.unvalued++;
        continue;
      }
      if (!d.prop.startsWith('--')) row.preprocessor++;
      else if (d.inTheme) row.theme++;
      else if (d.inRoot) row.root++;
      else row.other++;
      facts.values.push({ type: TYPE_OF[kind], value: d.value, name: d.prop, file, line: d.line });
      continue;
    }
    if (!d.inPage && LAYOUT_MAPPED.has(prop)) {
      bump(facts.layoutByProperty, prop);
      if (PHYSICAL_MARGIN_PADDING.has(prop)) bump(facts.physicalByFile, file);
    }
    const group = groupOf(prop);
    if (group === null) continue;
    for (const atom of rawAtoms(d.value, group)) {
      facts.values.push({ type: TYPE_OF[atom.kind], value: atom.text, file, line: d.line });
      let groups = facts.rawByFile.get(file);
      if (groups === undefined) facts.rawByFile.set(file, (groups = new Map()));
      bump(groups, group);
    }
  }
}

// rawKind parses its value; text the reader passes may still be something it can't parse (a template hole, a stray
// bracket): that text has no raw kind.
function safeRawKind(value: string): ReturnType<typeof rawKind> {
  try {
    return rawKind(value);
  } catch {
    return null;
  }
}

type Kind = NonNullable<ReturnType<typeof rawKind>>;
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark']);
const EASING_FUNCTIONS = new Set(['cubic-bezier', 'steps', 'linear']);

/**
 * The raw values in a constrained declaration, each one atom the proposal can read (`13px`, `#b00020`, `200ms`,
 * `ease-in`): a shadow is one value whole, a `font-family` list one value; everything else is split into its words and
 * colour or easing functions. A `var()` name is never raw, though a raw fallback is.
 */
function rawAtoms(value: string, group: Group): { kind: Kind; text: string }[] {
  const whole = safeRawKind(value);
  if (whole === null) return [];
  if (whole === 'shadow' && group === 'shadow') return [{ kind: 'shadow', text: value }];
  if (whole === 'font' && group === 'typography' && !/\d/.test(value)) return [{ kind: 'font', text: value }];
  const out: { kind: Kind; text: string }[] = [];
  const visit = (nodes: readonly ValueNode[]) => {
    for (const node of nodes) {
      if (node.type === 'word' || node.type === 'string') {
        const text = valueParser.stringify(node);
        const kind = safeRawKind(text);
        if (kind !== null && kind !== 'shadow') out.push({ kind, text });
      } else if (node.type === 'function') {
        const name = node.value.toLowerCase();
        if (COLOR_FUNCTIONS.has(name) || EASING_FUNCTIONS.has(name)) {
          const text = valueParser.stringify(node);
          const kind = safeRawKind(text);
          if (kind === 'color' || kind === 'easing') {
            out.push({ kind, text });
            continue;
          }
        }
        if (name === 'url') continue;
        if (name === 'var') {
          const comma = node.nodes.findIndex((n) => n.type === 'div' && n.value === ',');
          if (comma !== -1) visit(node.nodes.slice(comma + 1));
          continue;
        }
        visit(node.nodes);
      }
    }
  };
  try {
    visit(valueParser(value).nodes);
  } catch {
    return [];
  }
  return out;
}

// markdownInline refuses C0 controls, DEL and a lone surrogate; a path from the repo can hold them, so each is shown.
const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const md = (s: string) => markdownInline(s.replace(UNSAFE_TEXT, (c) => `\\u{${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}}`));

const MAX_ROWS = 50;
function capped<T>(rows: readonly T[], line: (r: T) => string, more: (n: number) => string): string[] {
  const out = rows.slice(0, MAX_ROWS).map(line);
  if (rows.length > MAX_ROWS) out.push(more(rows.length - MAX_ROWS));
  return out;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The scan's markdown: the eight sections Plan 4 Task 14 names, in its order, as `###` headings under the report's `## web`. */
export function renderWebScan(f: WebScanFacts, cssInJs: readonly string[]): string {
  const out: string[] = [];
  if (f.stopped !== null) {
    out.push(
      `The scan stopped after reading ${f.stopped.read} of ${f.stopped.total} style and markup files; every figure below is a lower bound.`,
      '',
    );
  }
  if (f.tooLarge.length > 0) {
    out.push(`Not read, larger than the scan's per-file cap: ${f.tooLarge.map(md).join(', ')}.`, '');
  }
  if (f.unreadable.length > 0) {
    out.push(`Not read: ${f.unreadable.map((u) => `${md(u.file)} (${md(u.reason)})`).join(', ')}.`, '');
  }

  out.push('### Frameworks', '');
  if (f.packages.length === 0) out.push('No package.json lists a web framework.');
  for (const { dir, pkg } of f.packages) {
    const t = classifyProject(pkg, {});
    const deps = { ...pkg.devDependencies, ...pkg.dependencies };
    const pin = (name: string) => (typeof deps[name] === 'string' ? `${md(name)} ${md(deps[name]!)}` : md(name));
    const frameworkDeps: Record<string, string> = { astro: 'astro', react: 'react', preact: 'preact', solid: 'solid-js', vue: 'vue', svelte: 'svelte' };
    const extra = ['tailwindcss', 'storybook', 'eslint', 'stylelint', 'typescript'].filter((n) => Object.hasOwn(deps, n));
    const listed = [...t.frameworks.map((fw) => pin(frameworkDeps[fw]!)), ...extra.map(pin)];
    out.push(`- ${md(dir === '.' ? 'the repository root' : dir)}: ${listed.join(', ')}`);
  }
  out.push('');

  out.push('### Where tokens live', '');
  const tokenRows = [...f.tokenFiles].sort(([a], [b]) => byCodePoint(a, b));
  if (tokenRows.length === 0) out.push('No custom properties or preprocessor variables were found.');
  else {
    out.push('| File | `:root` / `html` | Tailwind `@theme` | Other selectors | SCSS / Less variables | Without a raw value |', '| --- | --- | --- | --- | --- | --- |');
    out.push(
      ...capped(
        tokenRows,
        ([file, r]) => `| ${md(file)} | ${r.root} | ${r.theme} | ${r.other} | ${r.preprocessor} | ${r.unvalued} |`,
        (n) => `| and ${plural(n, 'more file')} | | | | | |`,
      ),
    );
  }
  out.push('');

  out.push('### Raw values per file', '');
  const rawRows = [...f.rawByFile].sort(([a], [b]) => byCodePoint(a, b));
  if (rawRows.length === 0) out.push('No raw values were found in constrained properties.');
  else {
    out.push(`| File | ${GROUPS.join(' | ')} |`, `| --- |${' --- |'.repeat(GROUPS.length)}`);
    out.push(
      ...capped(
        rawRows,
        ([file, g]) => `| ${md(file)} | ${GROUPS.map((x) => g.get(x) ?? 0).join(' | ')} |`,
        (n) => `| and ${plural(n, 'more file')} |${' |'.repeat(GROUPS.length)}`,
      ),
    );
  }
  out.push('');

  out.push('### Physical properties', '');
  const physical = [...f.physicalByFile.values()].reduce((a, b) => a + b, 0);
  out.push(`Physical margin/padding: ${physical}`, '');
  if (physical > 0) {
    out.push('`margin-left`, `margin-right`, `padding-left` and `padding-right` declarations, per file:', '', '| File | Declarations |', '| --- | --- |');
    out.push(
      ...capped(
        [...f.physicalByFile].sort(([a], [b]) => byCodePoint(a, b)),
        ([file, n]) => `| ${md(file)} | ${n} |`,
        (n) => `| and ${plural(n, 'more file')} | |`,
      ),
      '',
    );
  }
  const layout = [...f.layoutByProperty].sort(([a, x], [b, y]) => y - x || byCodePoint(a, b));
  if (layout.length > 0) {
    out.push('Every declaration stylelint\'s `property-layout-mappings` would flag, per property:', '', '| Property | Declarations |', '| --- | --- |');
    for (const [prop, n] of layout) out.push(`| ${md(prop)} | ${n} |`);
    out.push('');
  }
  out.push(`All layout-mapping findings: ${layout.reduce((a, [, n]) => a + n, 0)}`, '');

  out.push('### i18n', '');
  const libs = new Set<string>();
  for (const { pkg } of f.packages) {
    const deps = { ...pkg.devDependencies, ...pkg.dependencies };
    for (const name of I18N_PACKAGES) if (Object.hasOwn(deps, name)) libs.add(name);
  }
  out.push(`- Libraries: ${libs.size === 0 ? 'none listed' : [...libs].sort(byCodePoint).map(md).join(', ')}`);
  out.push(`- Astro \`i18n\` routing: ${f.astroI18n.length === 0 ? 'not configured' : `configured in ${f.astroI18n.map(md).join(', ')}`}`);
  if (f.catalogs.length === 0) out.push('- Catalogs: none found');
  else {
    out.push(`- Catalogs (${f.catalogs.length}):`);
    out.push(...capped(f.catalogs, (c) => `  - ${md(c)}`, (n) => `  - and ${plural(n, 'more file')}`));
  }
  out.push('');

  out.push('### Accessibility tests', '');
  const a11y = new Set<string>();
  for (const { pkg } of f.packages) for (const name of Object.keys({ ...pkg.devDependencies, ...pkg.dependencies })) if (isA11yPackage(name)) a11y.add(name);
  out.push(a11y.size === 0 ? 'No accessibility test package is listed.' : [...a11y].sort(byCodePoint).map((n) => `- ${md(n)}`).join('\n'));
  out.push('');

  out.push('### Existing tool suppressions and baselines', '');
  if (f.suppressionFiles.length === 0 && f.markers.size === 0) out.push('None found.');
  for (const file of f.suppressionFiles) out.push(`- ${md(file)}`);
  for (const [label, n] of f.markers) out.push(`- ${md(label)} comments in style and markup files: ${n}`);
  out.push('', 'izzy-ds runs every tool with these off, so what they hide is still reported.', '');

  out.push('### Not checked in v1', '');
  const notChecked: string[] = [];
  for (const name of cssInJs) notChecked.push(`- ${md(name)}: CSS-in-JS, which izzy-ds doesn't check in v1`);
  if (f.unsupportedFiles.length > 0) {
    notChecked.push(`- Files izzy-ds can't check (indented Sass, Stylus, SugarSS, MDX): ${f.unsupportedFiles.length}`);
    notChecked.push(...capped(f.unsupportedFiles, (u) => `  - ${md(u)}`, (n) => `  - and ${plural(n, 'more file')}`));
  }
  out.push(notChecked.length === 0 ? 'Nothing found.' : notChecked.join('\n'));
  out.push('');
  return out.join('\n');
}

/** The web adoption scan: read-only and bounded (see the module comment). */
export async function webScan(root: string, limits: WebScanLimits = {}): Promise<ScanSection> {
  const facts = await collectWebScan(root, limits);
  const cssInJs = [...new Set(facts.packages.flatMap(({ pkg }) => classifyProject(pkg, {}).cssInJs))].sort(byCodePoint);
  return { platform: 'web', markdown: renderWebScan(facts, cssInJs), values: facts.values, unsupported: cssInJs };
}
