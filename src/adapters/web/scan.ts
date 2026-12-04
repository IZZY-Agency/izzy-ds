// The web adoption scan (Plan 4 Task 14; spec §9.2 step 1): what a web project holds before izzy-ds checks it. Read-only:
// - it writes nothing (no fs write API here; Plan 0's hygiene test holds every module to that);
// - it runs no project code and no package manager: it loads none of the project's packages, parsers or config files.
//   Stylesheets and `<style>` blocks are read by the kit's own reader (scan/declarations.ts, on the kit's CSS tokenizer;
//   markup through the kit's htmlparser2 reading), package.json files are parsed as JSON, and an Astro config is parsed
//   with the kit's oxc-parser, never evaluated (scan/astro-config.ts);
// - every read is contained: one walk, Plan 0's expandRepoGlobs (it never enters or returns a symlink and keeps every
//   path inside the root), finds every file the scan reads (package.json files, Astro configs, style and markup files),
//   with one exclusion rule (generated folders by path segment, at every depth); each is read through readTextCapped
//   (no-follow open, a regular file only, at most the cap + 1 bytes), and counts in one file budget.
// Bounded: it reads at most `maxFiles` files, each at most `maxFileBytes`, so its work is linear in what it reads. A file
// over the cap is named and skipped; past the file budget the scan stops and says its figures are lower bounds.
import path from 'node:path';
import valueParser from 'postcss-value-parser';
import { markdownText as md } from '../../core/escape.js';
import { expandRepoGlobs } from '../../core/glob.js';
import type { DtcgType } from '../../core/names.js';
import { byCodePoint } from '../../core/order.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { readTextCapped } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { CSS_EXT, MARKUP_EXT, UNSUPPORTED_EXT, classifyProject, type PackageJson } from './project.js';
import { astroI18nRouting, type I18nRouting } from './scan/astro-config.js';
import { readStylesheet, type ScannedComment, type ScannedDeclaration } from './scan/declarations.js';
import { lineAt, lineIndex } from './scan/lines.js';
import { groupOf, type Group } from './source/constrained.js';
import { asciiLower, varReferences } from './source/css-tokens.js';
import { markupStyleBlocks } from './source/preprocessor-compile.js';
import { htmlComments } from './source/suppressions.js';
import { rawKind, rawParts, variableRefs } from './source/value-check.js';

export interface WebScanLimits {
  maxFiles?: number; // files read: package.json files, Astro configs, style and markup files
  maxFileBytes?: number; // per file
}
export const MAX_SCAN_FILES = 20_000;
export const MAX_SCAN_FILE_BYTES = 1024 * 1024;

const GROUPS: readonly Group[] = ['color', 'space', 'size', 'radius', 'typography', 'shadow', 'motion', 'border-width'];

// stylelint 17.16.0's physicalToFlowRelativeProperties (lib/reference/properties.mjs). `property-layout-mappings:
// 'flow-relative'` (lib/rules/property-layout-mappings/index.mjs) reports a declaration whose name, lower-cased as
// written, is one of them, unless the name is not standard syntax (`$x`, `@x`, interpolated, a Less merge), a custom
// property, or the declaration is inside `@page`; and, in `transition`, `transition-property` and `will-change` values,
// every value word that is one of them, `@page` or not.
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
// Spec §10's figure: declarations of these four, by name (decoded, ASCII case-folded), wherever they stand.
const PHYSICAL_MARGIN_PADDING: ReadonlySet<string> = new Set(['margin-left', 'margin-right', 'padding-left', 'padding-right']);

const NAMES_IN_VALUE = /^(?:transition|transition-property|will-change)$/i;
const VENDOR_PREFIX = /^-(?:webkit|moz|ms|o)-/;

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

// Build output, caches and generated folders: not the project's own source. APP_BUILD is an app's own build folder;
// OUTPUT_DIR is izzy-ds's generated token output. One rule for every file the scan finds: a path with one of these as
// any segment is skipped (node_modules is skipped by expandRepoGlobs itself).
const APP_BUILD = 'dist';
const GENERATED_DIRS = [
  '.git', APP_BUILD, 'build', '.astro', '.next', '.svelte-kit', '.output', '.vercel', '.netlify', 'coverage', '.izzy-ds', OUTPUT_DIR,
  'storybook-static',
];
const EXCLUDE = GENERATED_DIRS.flatMap((d) => [`${d}/**`, `**/${d}/**`]);
// `<style lang>` values the reader reads; any other (sass, stylus) is a language izzy-ds doesn't check.
const STYLE_LANGS = new Set(['css', 'pcss', 'postcss', 'scss', 'less']);

const extOf = (f: string) => path.posix.extname(f).toLowerCase();

export interface WebScanFacts {
  packages: { dir: string; pkg: PackageJson & { name?: string } }[]; // every package.json read, root and workspaces
  values: ImportedValue[];
  rawByFile: Map<string, Map<Group, number>>;
  tokenFiles: Map<string, { root: number; theme: number; other: number; preprocessor: number; unvalued: number }>;
  physicalByFile: Map<string, number>;
  layoutByProperty: Map<string, number>;
  catalogs: string[];
  astroI18n: { file: string; routing: I18nRouting }[]; // each Astro config read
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

  const styleExts = [...CSS_EXT, ...MARKUP_EXT].map((e) => e.slice(1));
  const files = await expandRepoGlobs(
    root,
    [
      'package.json',
      '**/package.json',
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
  const manifests: string[] = [];
  const configs: string[] = [];
  const styled: string[] = [];
  for (const f of [...new Set(files)].sort(byCodePoint)) {
    const ext = extOf(f);
    const base = path.posix.basename(f);
    if (base === 'package.json') manifests.push(f);
    else if (CSS_EXT.has(ext) || MARKUP_EXT.has(ext)) styled.push(f);
    else if (UNSUPPORTED_EXT.has(ext)) facts.unsupportedFiles.push(f);
    else if (base.startsWith('astro.config.')) configs.push(f);
    else if (SUPPRESSION_FILES.some((s) => f === s || f.endsWith(`/${s}`))) facts.suppressionFiles.push(f);
    else facts.catalogs.push(f);
  }

  // One budget for every file read: the manifests first (the report's first sections), then the configs, then styles.
  const toRead = [...manifests, ...configs, ...styled];
  if (toRead.length > maxFiles) facts.stopped = { read: maxFiles, total: toRead.length };
  for (const file of toRead.slice(0, maxFiles)) {
    const text = await readCapped(root, file, maxFileBytes, facts);
    if (text === null) continue;
    const ext = extOf(file);
    if (path.posix.basename(file) === 'package.json') {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const dir = path.posix.dirname(file);
          facts.packages.push({ dir, pkg: parsed as PackageJson });
        } else facts.unreadable.push({ file, reason: 'not a JSON object' });
      } catch {
        facts.unreadable.push({ file, reason: 'not JSON' });
      }
    } else if (!CSS_EXT.has(ext) && !MARKUP_EXT.has(ext)) {
      facts.astroI18n.push({ file, routing: astroI18nRouting(file, text) });
    } else if (CSS_EXT.has(ext)) {
      const lines = lineIndex(text);
      const read = readStylesheet(text, { lineComments: ext === '.scss' || ext === '.less' });
      countMarkers(facts, read.comments.map((c) => c.text));
      scanDeclarations(facts, file, read.declarations, lines);
    } else {
      const lines = lineIndex(text);
      const astro = ext === '.astro';
      countMarkers(facts, htmlComments(text, undefined, astro).map((c) => c.body));
      const comments: ScannedComment[] = [];
      for (const block of markupStyleBlocks(text, astro)) {
        if (block.external || !STYLE_LANGS.has(block.lang)) continue;
        const read = readStylesheet(block.content, { lineComments: block.lang === 'scss' || block.lang === 'less', base: block.contentStart });
        comments.push(...read.comments);
        scanDeclarations(facts, file, read.declarations, lines);
      }
      countMarkers(facts, comments.map((c) => c.text));
    }
  }
  return facts;
}

// Directives count only inside a real comment: a stylesheet's or `<style>` block's comments, a markup file's HTML comments.
function countMarkers(facts: WebScanFacts, comments: readonly string[]): void {
  for (const comment of comments) {
    for (const [label, re] of INLINE_MARKERS) {
      const n = comment.match(re)?.length ?? 0;
      if (n > 0) facts.markers.set(label, (facts.markers.get(label) ?? 0) + n);
    }
  }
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

// Kit readers throw on text they can't parse (a template hole, a stray bracket): that text has no raw value.
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

// A named value's kind when the whole declaration is one concrete value: no var() and no preprocessor variable in it.
function concreteKind(value: string): ReturnType<typeof rawKind> {
  if (value === '') return null;
  return safely(() => {
    const refs = variableRefs(value);
    return refs.custom.length > 0 || refs.preprocessor.length > 0 ? null : rawKind(value);
  }, null);
}

function scanDeclarations(facts: WebScanFacts, file: string, decls: readonly ScannedDeclaration[], lines: readonly number[]): void {
  const push = (type: DtcgType, value: string, offset: number, name?: string) =>
    facts.values.push({ type, value, ...(name === undefined ? {} : { name }), file, line: lineAt(lines, offset) });
  for (const d of decls) {
    if (d.prop.startsWith('--') || d.prop.startsWith('$') || (d.prop.startsWith('@') && !d.prop.startsWith('@{'))) {
      let row = facts.tokenFiles.get(file);
      if (row === undefined) facts.tokenFiles.set(file, (row = { root: 0, theme: 0, other: 0, preprocessor: 0, unvalued: 0 }));
      const kind = concreteKind(d.value);
      if (kind === null) {
        row.unvalued++;
        literalFallbacks(d.value, d.valueOffset, push);
        continue;
      }
      if (!d.prop.startsWith('--')) row.preprocessor++;
      else if (d.inTheme) row.theme++;
      else if (d.inRoot) row.root++;
      else row.other++;
      push(TYPE_OF[kind], d.value, d.offset, d.prop);
      continue;
    }
    if (d.standard && PHYSICAL_MARGIN_PADDING.has(asciiLower(d.prop))) bump(facts.physicalByFile, file);
    if (d.standard) {
      const written = d.written.toLowerCase();
      if (!d.inPage && LAYOUT_MAPPED.has(written)) bump(facts.layoutByProperty, written);
      if (NAMES_IN_VALUE.test(d.written)) {
        safely(() => {
          valueParser(d.value).walk((node) => {
            const word = node.type === 'word' ? node.value.toLowerCase() : '';
            if (LAYOUT_MAPPED.has(word)) bump(facts.layoutByProperty, word);
          });
        }, undefined);
      }
    }
    const group = groupOf(d.prop);
    if (group === null) continue;
    const parts = safely(() => rawParts(d.prop, d.value), []);
    // a font-family list is one font stack: one value whole, as the proposal reads it
    if (group === 'typography' && asciiLower(d.prop).replace(VENDOR_PREFIX, '') === 'font-family' && parts.length > 0 && safely(() => rawKind(d.value), null) === 'font') {
      bump(rawGroups(facts, file), 'typography');
      push('fontFamily', d.value, d.valueOffset);
      continue;
    }
    for (const part of parts) {
      bump(rawGroups(facts, file), part.group);
      const kind = part.group === 'shadow' ? 'shadow' : safely(() => rawKind(part.text), null);
      if (kind !== null) push(TYPE_OF[kind], part.text, d.valueOffset + part.start);
    }
  }
}

function rawGroups(facts: WebScanFacts, file: string): Map<Group, number> {
  let groups = facts.rawByFile.get(file);
  if (groups === undefined) facts.rawByFile.set(file, (groups = new Map()));
  return groups;
}

// The literal fallbacks of a named value that refers to another (`--accent: var(--brand, #369)`): each concrete one is
// a raw value without a name, at its own place; a fallback that refers further is read the same way.
function literalFallbacks(value: string, offset: number, push: (type: DtcgType, value: string, offset: number) => void): void {
  const { references } = safely(() => varReferences(value), { references: [], errors: 0, malformed: 0 });
  for (const ref of references) {
    if (ref.fallback === null) continue;
    const start = ref.end - 1 - ref.fallback.length;
    const text = ref.fallback.trim();
    const at = start + (ref.fallback.length - ref.fallback.trimStart().length);
    const kind = concreteKind(text);
    if (kind !== null) push(TYPE_OF[kind], text, offset + at);
    else literalFallbacks(ref.fallback, offset + start, push);
  }
}

const MAX_ROWS = 50;
// The first MAX_ROWS rows, then one row for the rest: it carries the rest's totals, so the rows of every table sum to
// its headline in every numeric column (PR #44 review 1, S10).
function capped<T>(rows: readonly T[], line: (r: T) => string, more: (rest: readonly T[]) => string): string[] {
  const out = rows.slice(0, MAX_ROWS).map(line);
  if (rows.length > MAX_ROWS) out.push(more(rows.slice(MAX_ROWS)));
  return out;
}
const total = <T>(rows: readonly T[], of: (r: T) => number) => rows.reduce((n, r) => n + of(r), 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The scan's markdown: the eight sections Plan 4 Task 14 names, in its order, as `###` headings under the report's `## web`. */
export function renderWebScan(f: WebScanFacts, cssInJs: readonly string[]): string {
  const out: string[] = [];
  if (f.stopped !== null) {
    out.push(
      `The scan stopped after reading ${f.stopped.read} of ${f.stopped.total} files (package.json files, Astro configs, style and markup files); every figure below is a lower bound.`,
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
  const webPackages = f.packages.filter(({ pkg }) => classifyProject(pkg, {}).frameworks.length > 0);
  if (webPackages.length === 0) out.push('No package.json lists a web framework.');
  for (const { dir, pkg } of webPackages) {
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
        (rest) =>
          `| and ${plural(rest.length, 'more file')} | ${total(rest, ([, r]) => r.root)} | ${total(rest, ([, r]) => r.theme)} | ${total(rest, ([, r]) => r.other)} | ${total(rest, ([, r]) => r.preprocessor)} | ${total(rest, ([, r]) => r.unvalued)} |`,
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
        (rest) => `| and ${plural(rest.length, 'more file')} | ${GROUPS.map((x) => total(rest, ([, g]) => g.get(x) ?? 0)).join(' | ')} |`,
      ),
    );
  }
  out.push('');

  out.push('### Physical properties', '');
  const physical = [...f.physicalByFile.values()].reduce((a, b) => a + b, 0);
  out.push(`Physical margin/padding: ${physical}`, '');
  if (physical > 0) {
    out.push(
      '`margin-left`, `margin-right`, `padding-left` and `padding-right` declarations, counted by name wherever they stand (`@page` included), per file:',
      '',
      '| File | Declarations |',
      '| --- | --- |',
    );
    out.push(
      ...capped(
        [...f.physicalByFile].sort(([a], [b]) => byCodePoint(a, b)),
        ([file, n]) => `| ${md(file)} | ${n} |`,
        (rest) => `| and ${plural(rest.length, 'more file')} | ${total(rest, ([, n]) => n)} |`,
      ),
      '',
    );
  }
  const layout = [...f.layoutByProperty].sort(([a, x], [b, y]) => y - x || byCodePoint(a, b));
  if (layout.length > 0) {
    out.push(
      "Every finding stylelint 17.16.0's `property-layout-mappings` (flow-relative) reports: a physical property declared outside `@page`, and a physical property named in a `transition`, `transition-property` or `will-change` value. Per property:",
      '',
      '| Property | Findings |',
      '| --- | --- |',
    );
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
  const configured = f.astroI18n.filter((c) => c.routing.state === 'configured');
  const undetermined = f.astroI18n.flatMap((c) => (c.routing.state === 'undetermined' ? [{ file: c.file, reason: c.routing.reason }] : []));
  const routing =
    configured.length > 0
      ? `configured in ${configured.map((c) => md(c.file)).join(', ')}`
      : undetermined.length > 0
        ? `undetermined: ${undetermined.map((u) => `${md(u.file)} (${md(u.reason)})`).join(', ')}`
        : 'not configured';
  out.push(`- Astro \`i18n\` routing: ${routing}`);
  if (f.catalogs.length === 0) out.push('- Catalogs: none found');
  else {
    out.push(`- Catalogs (${f.catalogs.length}):`);
    out.push(...capped(f.catalogs, (c) => `  - ${md(c)}`, (rest) => `  - and ${plural(rest.length, 'more file')}`));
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
  for (const [label, n] of f.markers) out.push(`- ${md(label)} directives in comments of style and markup files: ${n}`);
  out.push('', 'izzy-ds runs every tool with these off, so what they hide is still reported.', '');

  out.push('### Not checked in v1', '');
  const notChecked: string[] = [];
  for (const name of cssInJs) notChecked.push(`- ${md(name)}: CSS-in-JS, which izzy-ds doesn't check in v1`);
  if (f.unsupportedFiles.length > 0) {
    notChecked.push(`- Files izzy-ds can't check (indented Sass, Stylus, SugarSS, MDX): ${f.unsupportedFiles.length}`);
    notChecked.push(...capped(f.unsupportedFiles, (u) => `  - ${md(u)}`, (rest) => `  - and ${plural(rest.length, 'more file')}`));
  }
  notChecked.push(
    '- ESLint directives in script files are not counted: the scan reads comments only in stylesheets, `<style>` blocks and the HTML of markup files.',
  );
  out.push(notChecked.join('\n'));
  out.push('');
  return out.join('\n');
}

/** The web adoption scan: read-only and bounded (see the module comment). */
export async function webScan(root: string, limits: WebScanLimits = {}): Promise<ScanSection> {
  const facts = await collectWebScan(root, limits);
  const cssInJs = [...new Set(facts.packages.flatMap(({ pkg }) => classifyProject(pkg, {}).cssInJs))].sort(byCodePoint);
  return { platform: 'web', markdown: renderWebScan(facts, cssInJs), values: facts.values, unsupported: cssInJs };
}
