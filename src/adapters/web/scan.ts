// The web adoption scan (Plan 4 Task 14; spec §9.2 step 1): what a web project holds before izzy-ds checks it. Read-only:
// - it writes nothing (no fs write API here; Plan 0's hygiene test holds every module to that);
// - it runs no project code and no package manager: it loads none of the project's packages, parsers or config files.
//   Stylesheets and `<style>` blocks are parsed by the kit's own pinned postcss, postcss-scss and postcss-less, parse
//   only (scan/styles.ts; markup through the kit's htmlparser2 reading), package.json files are parsed as JSON, and an
//   Astro config is parsed with the kit's oxc-parser, never evaluated (scan/astro-config.ts);
// - every read is contained: one walk, Plan 0's walkRepo (it never enters or returns a symlink and keeps every
//   path inside the root), finds every file the scan reads (package.json files, Astro configs, style and markup files),
//   with one exclusion rule (generated folders by path segment, at every depth); each is read through readTextCapped
//   (no-follow open, a regular file only, at most the cap + 1 bytes), and counts in one file budget.
// Bounded: it reads at most `maxFiles` files, each at most `maxFileBytes`, so its work is linear in what it reads. A file
// over the cap is named and skipped; past the file budget the scan stops and says its figures are lower bounds. A style
// or markup file a parser refuses is named with the parser's message, none of its figures count, and the report says
// its figures are lower bounds.
import path from 'node:path';
import valueParser from 'postcss-value-parser';
import { markdownText as md } from '../../core/escape.js';
import { scanGapText } from '../../check/gaps.js';
import { walkRepo, type RepoGap } from '../../core/glob.js';
import type { DtcgType } from '../../core/names.js';
import { byCodePoint } from '../../core/order.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { readTextCapped } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { CSS_EXT, MARKUP_EXT, UNSUPPORTED_EXT, classifyProject, type PackageJson } from './project.js';
import { astroI18nRouting, type I18nRouting } from './scan/astro-config.js';
import { literalFallbacks } from './scan/fallbacks.js';
import { familyList, namedKind, TYPE_OF } from './scan/grammar.js';
import { lineAt, lineIndex } from './scan/lines.js';
import { readStyles, type ScannedDeclaration, type StyleSyntax } from './scan/styles.js';
import { groupOf, type Group } from './source/constrained.js';
import { asciiLower } from './source/css-tokens.js';
import { markupStyleBlocks } from './source/preprocessor-compile.js';
import { htmlComments } from './source/suppressions.js';
import { propertyStem, rawKind, rawParts } from './source/value-check.js';

export interface WebScanLimits {
  maxFiles?: number; // files read: package.json files, Astro configs, style and markup files
  maxFileBytes?: number; // per file
}
export const MAX_SCAN_FILES = 20_000;
export const MAX_SCAN_FILE_BYTES = 1024 * 1024;
// postcss-less 6.0.0 is quadratic in its input (lib/index.js runs a whole-input lastIndexOf per node): measured
// (review 3, evidence/review3/measure.txt) 1.1 s for an ordinary 256 KiB Less file and 16.8 s for 1 MiB. Less
// stylesheets and `lang="less"` blocks have this lower cap.
export const MAX_LESS_BYTES = 256 * 1024;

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
// any segment is pruned during the walk, at every depth, dot entries under it included (node_modules is skipped by
// walkRepo itself).
const APP_BUILD = 'dist';
const GENERATED_DIRS = [
  '.git', APP_BUILD, 'build', '.astro', '.next', '.svelte-kit', '.output', '.vercel', '.netlify', 'coverage', '.izzy-ds', OUTPUT_DIR,
  'storybook-static',
];
// `<style lang>` values the reader reads; any other (sass, stylus) is a language izzy-ds doesn't check.
const STYLE_LANGS = new Set(['css', 'pcss', 'postcss', 'scss', 'less']);

const extOf = (f: string) => path.posix.extname(f).toLowerCase();
// `.scss` / `lang="scss"` and `.less` / `lang="less"` by their parsers; CSS, `.pcss` and `.postcss` by postcss.
const syntaxOf = (lang: string): StyleSyntax => (lang === 'scss' ? 'scss' : lang === 'less' ? 'less' : 'css');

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
  gaps: RepoGap[]; // what the walk could not look at (issue #121)
  tooLarge: string[];
  unreadable: { file: string; reason: string }[];
  notParsed: { file: string; line: number | null; message: string }[]; // a parser refused it, or its reading threw: nothing of the file counts
  stopped: { read: number; total: number } | null;
}

const emptyFacts = (): WebScanFacts => ({
  packages: [], values: [], rawByFile: new Map(), tokenFiles: new Map(), physicalByFile: new Map(),
  layoutByProperty: new Map(), catalogs: [], astroI18n: [], suppressionFiles: [], markers: new Map(),
  unsupportedFiles: [], gaps: [], tooLarge: [], unreadable: [], notParsed: [], stopped: null,
});

/** What a web project holds, read-only and bounded (see the module comment). */
export async function collectWebScan(root: string, limits: WebScanLimits = {}): Promise<WebScanFacts> {
  const maxFiles = limits.maxFiles ?? MAX_SCAN_FILES;
  const maxFileBytes = limits.maxFileBytes ?? MAX_SCAN_FILE_BYTES;
  const facts = emptyFacts();

  const styleExts = [...CSS_EXT, ...MARKUP_EXT].map((e) => e.slice(1));
  const { files, gaps } = await walkRepo(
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
    [],
    { skipNames: GENERATED_DIRS },
  );
  facts.gaps = gaps;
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
  // A config the scan does not read leaves its routing undetermined (T20), never "not configured".
  for (const file of configs) if (toRead.indexOf(file) >= maxFiles) facts.astroI18n.push({ file, routing: { state: 'undetermined', reason: "not read: past the scan's file budget" } });
  for (const file of toRead.slice(0, maxFiles)) {
    const text = await readCapped(root, file, extOf(file) === '.less' ? Math.min(maxFileBytes, MAX_LESS_BYTES) : maxFileBytes, facts);
    const ext = extOf(file);
    if (text === null) {
      if (configs.includes(file)) {
        const why = facts.tooLarge.at(-1) === file ? "larger than the scan's per-file cap" : 'unreadable';
        facts.astroI18n.push({ file, routing: { state: 'undetermined', reason: `not read: ${why}` } });
      }
      continue;
    }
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
    } else {
      // Everything read from a style or markup file is read into its own facts first, behind one boundary: a file a
      // parser refuses, or whose reading throws for any reason, is never half-counted (review 3, R01).
      const own = emptyFacts();
      const refused = readStyleFile(own, file, ext, text, maxFileBytes);
      if (refused === 'too large') facts.tooLarge.push(file);
      else if (refused !== null) facts.notParsed.push({ file, ...refused });
      else merge(facts, own);
    }
  }
  return facts;
}

// A style or markup file's figures, into `own`: null when read, else why not (nothing of it may count then).
function readStyleFile(own: WebScanFacts, file: string, ext: string, text: string, maxFileBytes: number): 'too large' | { line: number | null; message: string } | null {
  try {
    const lines = lineIndex(text);
    const astro = ext === '.astro';
    const sheets = CSS_EXT.has(ext)
      ? [{ content: text, syntax: syntaxOf(ext.slice(1)), base: 0 }]
      : markupStyleBlocks(text, astro)
          .filter((b) => !b.external && STYLE_LANGS.has(b.lang))
          .map((b) => ({ content: b.content, syntax: syntaxOf(b.lang), base: b.contentStart }));
    const lessCap = Math.min(maxFileBytes, MAX_LESS_BYTES);
    if (sheets.some((sheet) => sheet.syntax === 'less' && Buffer.byteLength(sheet.content) > lessCap)) return 'too large';
    const reads = [];
    for (const sheet of sheets) {
      const read = readStyles(sheet.content, sheet.syntax, sheet.base);
      if (!read.ok) return { line: read.offset === null ? null : lineAt(lines, read.offset), message: read.message };
      reads.push(read);
    }
    if (!CSS_EXT.has(ext)) countMarkers(own, htmlComments(text, undefined, astro).map((c) => c.body));
    for (const read of reads) {
      countMarkers(own, read.comments);
      scanDeclarations(own, file, read.declarations, lines);
    }
    return null;
  } catch (err) {
    return { line: null, message: (err instanceof Error ? err.message : String(err)).split('\n')[0]! };
  }
}

// One file's facts into the scan's.
function merge(facts: WebScanFacts, own: WebScanFacts): void {
  for (const v of own.values) facts.values.push(v);
  for (const [file, groups] of own.rawByFile) facts.rawByFile.set(file, groups);
  for (const [file, row] of own.tokenFiles) facts.tokenFiles.set(file, row);
  for (const [file, n] of own.physicalByFile) bump(facts.physicalByFile, file, n);
  for (const [prop, n] of own.layoutByProperty) bump(facts.layoutByProperty, prop, n);
  for (const [label, n] of own.markers) bump(facts.markers, label, n);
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

function scanDeclarations(facts: WebScanFacts, file: string, decls: readonly ScannedDeclaration[], lines: readonly number[]): void {
  const push = (type: DtcgType, value: string, offset: number, name?: string) =>
    facts.values.push({ type, value, ...(name === undefined ? {} : { name }), file, line: lineAt(lines, offset) });
  for (const d of decls) {
    if (d.descriptor) continue; // `@font-face { font-family: … }` names a face; it uses nothing (review 3, R09)
    if (d.prop.startsWith('--') || d.prop.startsWith('$') || (d.prop.startsWith('@') && !d.prop.startsWith('@{'))) {
      let row = facts.tokenFiles.get(file);
      if (row === undefined) facts.tokenFiles.set(file, (row = { root: 0, theme: 0, other: 0, preprocessor: 0, unvalued: 0 }));
      const kind = namedKind(d.value);
      if (kind === null) {
        row.unvalued++;
        safely(() => literalFallbacks(d.value, (type, value, offset) => push(type, value, d.valueOffset + offset)), undefined);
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
    // PostCSS (8.5.31, lib/parser.js `decl`, and postcss-scss) moves a leading `_` or `*` hack into raws.before, so
    // stylelint's rule sees the name without it (T17)
    const stylelintProp = d.written[0] === '_' || d.written[0] === '*' ? d.written.slice(1) : d.written;
    if (d.standard && !stylelintProp.startsWith('--')) {
      const written = stylelintProp.toLowerCase();
      if (!d.inPage && LAYOUT_MAPPED.has(written)) bump(facts.layoutByProperty, written);
      if (NAMES_IN_VALUE.test(stylelintProp)) {
        safely(() => {
          valueParser(d.value).walk((node) => {
            const word = node.type === 'word' ? node.value.toLowerCase() : '';
            if (LAYOUT_MAPPED.has(word)) bump(facts.layoutByProperty, word);
          });
        }, undefined);
      }
    }
    // the group by the property's literal stem, as the rule decides it: `padding+` and `padding-#{$side}` are padding (T10)
    const stem = propertyStem(d.prop);
    const group = stem === null ? null : groupOf(stem);
    if (group === null) continue;
    const parts = safely(() => rawParts(d.prop, d.value), []);
    // a font-family list the rule flags is one font stack, read by its grammar: one value whole, as the proposal reads it
    if (group === 'typography' && asciiLower(stem!).replace(VENDOR_PREFIX, '') === 'font-family' && parts.length > 0 && safely(() => familyList(d.value), null) !== null) {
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
    out.push(`Not read, larger than the scan's per-file cap (${MAX_SCAN_FILE_BYTES / 1024} KiB; ${MAX_LESS_BYTES / 1024} KiB for Less, whose parser is quadratic): ${f.tooLarge.map(md).join(', ')}.`, '');
  }
  if (f.unreadable.length > 0) {
    out.push(`Not read: ${f.unreadable.map((u) => `${md(u.file)} (${md(u.reason)})`).join(', ')}.`, '');
  }
  if (f.notParsed.length > 0) {
    out.push(
      `${plural(f.notParsed.length, 'style or markup file was', 'style or markup files were')} not read because a parser refused ${f.notParsed.length === 1 ? 'it' : 'them'} (listed under "Not read: does not parse"); every figure below is a lower bound.`,
      '',
    );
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

  if (f.notParsed.length > 0) {
    out.push('### Not read: does not parse', '');
    out.push(
      ...capped(
        f.notParsed,
        (n) => `- ${md(n.file)}${n.line === null ? '' : `, line ${n.line}`}: ${md(n.message)}`,
        (rest) => `- and ${plural(rest.length, 'more file')}`,
      ),
    );
    out.push('');
  }
  return out.join('\n');
}

/** The web adoption scan: read-only and bounded (see the module comment). */
export async function webScan(root: string, limits: WebScanLimits = {}): Promise<ScanSection> {
  const facts = await collectWebScan(root, limits);
  const cssInJs = [...new Set(facts.packages.flatMap(({ pkg }) => classifyProject(pkg, {}).cssInJs))].sort(byCodePoint);
  return { platform: 'web', markdown: renderWebScan(facts, cssInJs), values: facts.values, unsupported: [...cssInJs, ...facts.gaps.map(scanGapText)] };
}
