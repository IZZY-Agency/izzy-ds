// The read-only `adopt` scan (spec §9.2 step 1): which platforms the repo holds, what each adapter finds, whether a
// PRODUCT.md and a DESIGN.md exist, and the raw values an existing DESIGN.md's frontmatter already names, so the
// proposal merges them instead of overwriting the file. Nothing here writes: the command writes the rendered report at
// REPORT_PATH, and nothing else (global constraints).
//
// Hostile repos: the scan itself reads only two root files, each through Plan 0's contained read (a symlink out of the
// repo, a FIFO or a folder is refused, never followed), each through a read bounded at MAX_FILE_BYTES + 1 bytes.
// A PRODUCT.md or DESIGN.md that can't be used (a link izzy-ds doesn't follow, unreadable, too large, frontmatter it can't
// read) is never an error: it is carried in `problems` and shown in the report. The walking of source trees is the
// adapters' (`Adapter.scan`), under their own budgets.
import { stat } from 'node:fs/promises';
import { isMap, isScalar, LineCounter, parseDocument, type Node as YamlNode } from 'yaml';
import type { Adapter } from '../../core/adapter.js';
import { markdownText } from '../../core/escape.js';
import type { RepoGap } from '../../core/glob.js';
import type { DtcgType } from '../../core/names.js';
import { readTextCapped, resolveInside, UnsafePathError } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { FRONTMATTER_KEYS, locateFrontmatter } from '../../tokens/design-md/files.js';
import { byCodePoint } from '../../core/order.js';
import { assertLooked, detectionGaps, detectionLines, type DetectionGap } from '../detect.js';
import { shellWord } from '../shell.js';
import { ADOPT_PHASES, flagOf } from './phases.js';

export const REPORT_PATH = '.izzy-ds/adoption-report.md';

/** Why a PRODUCT.md or DESIGN.md that is there can't be used: a link izzy-ds doesn't follow, a file it can't read or that is too large, frontmatter it can't read. */
export interface FileProblem {
  kind: 'link' | 'unreadable' | 'too-large' | 'frontmatter';
  detail: string; // what is wrong, for the report
}

export interface ScanResult {
  platforms: Platform[];
  gaps: DetectionGap[]; // the folders detection could not look in, so a platform may be missing from `platforms` (issue #253)
  sections: ScanSection[];
  product: boolean;
  design: { present: boolean; values: ImportedValue[] }; // DESIGN.md frontmatter values, with file 'DESIGN.md'
  problems?: { product?: FileProblem; design?: FileProblem }; // present only when a file that is there can't be used
}

const PRODUCT_MD = 'PRODUCT.md';
const DESIGN_MD = 'DESIGN.md';
const MAX_FILE_BYTES = 1024 * 1024;

/** True for the error an adapter throws from a part it hasn't built yet (a NotBuiltError): matched by name. */
export const isNotBuilt = (e: unknown): e is Error => e instanceof Error && e.name === 'NotBuiltError';

/**
 * The detected platforms whose adapter declares that its adoption scan isn't built (review D07). No scan() is run: a
 * planning command learns this from the declaration. What a recovery text tells the reader is derived from it.
 */
export async function unscannablePlatforms(root: string, adapters: readonly Adapter[]): Promise<Platform[]> {
  const out: Platform[] = [];
  // no gap to say here: this only words a next step or a refusal; the scan itself says each folder it can't list
  for (const adapter of adapters) if (adapter.scanNotBuilt && (await adapter.detect(root)).found) out.push(adapter.platform);
  return out;
}

/**
 * Read-only: asks each adapter in order whether its platform is here, and scans only those that say yes. None found while
 * a folder could not be looked in, or a project file could not be read, is a PlanError that names it (assertLooked).
 */
export async function runScan(root: string, adapters: readonly Adapter[]): Promise<ScanResult> {
  const platforms: Platform[] = [];
  const sections: ScanSection[] = [];
  const met: { platform: Platform; gaps: RepoGap[] }[] = [];
  for (const adapter of adapters) {
    const detection = await adapter.detect(root);
    met.push({ platform: adapter.platform, gaps: detection.gaps });
    if (!detection.found) continue;
    platforms.push(adapter.platform);
    sections.push(await adapter.scan(root, detection.gaps.map((g) => g.path))); // the report says those with the platforms
  }
  const gaps = detectionGaps(met);
  assertLooked({ platforms, gaps });
  const product = await probe(root, PRODUCT_MD);
  const design = await probe(root, DESIGN_MD);
  const problems: NonNullable<ScanResult['problems']> = {};
  if (product.problem) problems.product = product.problem;
  else if (product.found) {
    // read, bounded, as DESIGN.md is (A4-19): a stat alone says nothing of whether izzy-ds can read it, or of its size
    const read = await readBounded(root, PRODUCT_MD);
    if ('problem' in read) problems.product = read.problem;
  }
  let values: ImportedValue[] = [];
  if (design.problem) problems.design = design.problem;
  else if (design.found) {
    const read = await readBounded(root, DESIGN_MD);
    if ('problem' in read) problems.design = read.problem;
    else {
      const parsed = designValues(read.text);
      if ('problem' in parsed) problems.design = parsed.problem;
      else values = parsed.values;
    }
  }
  return {
    platforms,
    gaps,
    sections,
    product: product.found,
    design: { present: design.found, values },
    ...(problems.product || problems.design ? { problems } : {}),
  };
}

const problemOf = (err: unknown): FileProblem => {
  if (err instanceof UnsafePathError) return { kind: 'link', detail: err.message };
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return { kind: 'unreadable', detail: typeof code === 'string' ? code : err instanceof Error ? err.message : String(err) };
};

// Whether `rel` is there, resolved inside the root: a missing file is `found: false`, a regular file is `found: true`, and
// anything else (a link out of the repo or that leads nowhere, a folder, a FIFO, a file that can't be examined) is found
// with a problem, never an error.
async function probe(root: string, rel: string): Promise<{ found: boolean; problem?: FileProblem }> {
  try {
    const st = await stat(await resolveInside(root, rel));
    if (st.isFile()) return { found: true };
    return { found: true, problem: { kind: 'unreadable', detail: st.isDirectory() ? 'it is a folder, not a file' : 'it is not a regular file (a FIFO, socket or device)' } };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { found: false };
    return { found: true, problem: problemOf(err) };
  }
}

// PRODUCT.md or DESIGN.md through the contained read bounded at MAX_FILE_BYTES + 1 bytes: its text, or the problem.
async function readBounded(root: string, rel: string): Promise<{ text: string } | { problem: FileProblem }> {
  try {
    const { text, tooLarge } = await readTextCapped(root, rel, MAX_FILE_BYTES);
    return tooLarge ? { problem: { kind: 'too-large', detail: '' } } : { text };
  } catch (err) {
    return { problem: problemOf(err) };
  }
}

// Flow brackets nested deeper than this, outside quoted scalars and comments, make the frontmatter unreadable before
// a parser sees it: a parser recurses once per level.
const MAX_FLOW_DEPTH = 64;

// One linear pass: the deepest nesting of `[` and `{` outside quoted scalars and `#` comments, stopping once past the cap.
function flowDepthExceeds(yaml: string, cap: number): boolean {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < yaml.length; i++) {
    const c = yaml[i];
    if (quote !== null) {
      if (quote === '"' && c === '\\') i++;
      else if (c === quote) {
        if (quote === "'" && yaml[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    const before = i === 0 ? '\n' : yaml[i - 1]!;
    if (c === '#' && /[\s]/.test(before)) {
      while (i < yaml.length && yaml[i] !== '\n') i++;
    } else if ((c === '"' || c === "'") && /[\s\[{,:?-]/.test(before)) quote = c; // an apostrophe inside a word opens nothing
    else if (c === '[' || c === '{') {
      if (++depth > cap) return true;
    } else if ((c === ']' || c === '}') && depth > 0) depth--;
  }
  return false;
}

const unreadable = (detail: string): { problem: FileProblem } => ({ problem: { kind: 'frontmatter', detail } });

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
 * file order, each named by its path (`colors.accent`, `components.button.padding`), each exactly as the file writes it
 * (the failsafe schema keeps every scalar a string: `1.50` stays `1.50`, never `1.5`). A reference (`{colors.accent}`)
 * isn't a raw value, and anything but a scalar (an alias, a list) or a plain null is skipped. A file with no
 * frontmatter, or an empty block, holds none; a block izzy-ds can't read (the locator says so, or it isn't a YAML
 * mapping holding a DESIGN.md key, or it is nested too deep to parse) is a problem, as Plan 1's splice would refuse it.
 */
function designValues(text: string): { values: ImportedValue[] } | { problem: FileProblem } {
  const found = locateFrontmatter(text);
  if (found.kind === 'none') return { values: [] };
  if (found.kind === 'unreadable')
    return unreadable(found.why === 'unclosed' ? 'it is never closed' : `the line ${JSON.stringify(found.line)} looks like a delimiter but isn't exactly "---"`);
  if (found.yaml === '') return { values: [] };
  if (flowDepthExceeds(found.yaml, MAX_FLOW_DEPTH)) return unreadable(`its flow collections are nested more than ${MAX_FLOW_DEPTH} deep`);
  const lines = new LineCounter();
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(found.yaml, { schema: 'failsafe', lineCounter: lines });
  } catch {
    return unreadable('it is nested too deep to parse'); // e.g. a RangeError from the parser's recursion
  }
  if (doc.errors.length > 0) return unreadable("it isn't valid YAML");
  if (!isMap(doc.contents)) return unreadable("it isn't a YAML mapping");
  const topKeys = doc.contents.items.map((pair) => (isScalar(pair.key) ? String(pair.key.value) : ''));
  if (!topKeys.some((k) => FRONTMATTER_KEYS.includes(k))) return unreadable("it isn't DESIGN.md frontmatter (no name, colors or other DESIGN.md key)");
  const out: ImportedValue[] = [];
  const add = (type: DtcgType, node: YamlNode, name: string) => {
    if (!isScalar(node) || typeof node.value !== 'string') return;
    if (node.type === 'PLAIN' && /^(?:~|null|Null|NULL)$/.test(node.value)) return;
    const value = node.value.trim();
    if (value === '' || /^\{.*\}$/.test(value)) return;
    const line = node.range ? lines.linePos(node.range[0]).line + found.firstLine - 1 : undefined;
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
          if (type && isScalar(v) && typeof v.value === 'string') add(type(v.value.trim()), v, `typography.${style}.${k}`);
        }
    else if (group === 'components')
      for (const [component, props] of entries(node))
        for (const [k, v] of entries(props)) if (Object.hasOwn(COMPONENT_TYPES, k)) add(COMPONENT_TYPES[k], v, `components.${component}.${k}`);
  }
  return { values: out };
}



// An inline code span holding `s` verbatim: fenced by one more backtick than its longest run.
function codeSpan(s: string): string {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s.replace(/\r\n|\r|\n/g, ' ')}${pad}${fence}`;
}

/**
 * The prefix every custom property the scan found shares, `izzy` for `--izzy-color-ink` and `--izzy-space-2`, or null:
 * when there is none, when one has no prefix of its own (`--izzy`), or when two differ. Only a prefix a config takes
 * (a lowercase letter, then letters and digits) counts.
 */
export function sharedCustomPropertyPrefix(scan: Pick<ScanResult, 'sections'>): string | null {
  const names = scan.sections.flatMap((s) => s.values).flatMap((v) => (v.name?.startsWith('--') === true ? [v.name] : []));
  const prefixes = new Set(names.map((n) => /^--([a-z][a-z0-9]*)-./.exec(n)?.[1] ?? null));
  const [only] = prefixes;
  return prefixes.size === 1 && only !== undefined ? only : null;
}

/**
 * The adoption report (spec §9.2 step 1), in this order: the title and the line that says what ran, platforms, product
 * and design files, the raw values per file, one section per scanned platform holding its adapter's markdown verbatim
 * (where tokens live today, the i18n setup and existing accessibility tests are that markdown's contract, Plans 4–6),
 * what isn't checked (spec §7.1a) and the next step. Every path and value from the repo is escaped as inline markdown.
 * `cli` is the pinned izzy-ds prefix (Task 2's cliCommand). `defaultPrefix` is the token prefix `adopt --import` takes
 * with no --prefix (setup's defaultPrefix; null when it can't derive one): when the scanned custom properties all share
 * another prefix, the next steps say so and name --prefix (issue #97 finding 5).
 */
/** The prefix `adopt --import` takes with no --prefix for one package (null: it can't derive one); `packageDir` when the
 * advice names it with --package-dir (review codex-1 F09: a monorepo's app, before a config records it). */
export interface PrefixAdvice {
  packageDir?: string;
  prefix: string | null;
}

export function renderAdoptionReport(scan: ScanResult, version: string, date: string, cli: string, defaultPrefix?: string | null | readonly PrefixAdvice[]): string {
  const md = markdownText;
  const out: string[] = [];
  // A version or date is mid-sentence, so markdownInline's line-start escapes (`0\.1.0`) would only show; one with
  // nothing markdown could read is printed as it is.
  const plain = (s: string) => (/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(s) ? s : md(s));
  out.push('# izzy-ds adoption report', '', `Generated by izzy-ds ${plain(version)} on ${plain(date)}. This scan changed nothing else.`, '');

  out.push('## Platforms', '');
  if (scan.platforms.length === 0) out.push('No supported platform was detected.');
  else for (const p of scan.platforms) out.push(`- ${md(p)}`);
  for (const l of detectionLines(scan.gaps)) out.push('', md(l));
  out.push('');

  out.push('## Product and design files', '');
  const problem = (p: FileProblem): string => {
    const detail = p.detail === '' ? '' : ` (${md(p.detail)})`;
    switch (p.kind) {
      case 'link':
        return `found, but it is a link izzy-ds doesn't follow${detail}; replace it with a regular file in the repository`;
      case 'unreadable':
        return `found, but izzy-ds can't read it${detail}; fix its permissions or make it a regular file`;
      case 'too-large':
        return 'found, but it is larger than 1 MiB, which izzy-ds does not read; shrink it';
      case 'frontmatter':
        return `found, but its frontmatter can't be read${detail}; fix it by hand before --propose`;
    }
  };
  out.push(`- ${PRODUCT_MD}: ${scan.problems?.product ? problem(scan.problems.product) : scan.product ? 'found' : 'not found'}`);
  const n = scan.design.values.length;
  out.push(
    `- ${DESIGN_MD}: ${
      scan.problems?.design
        ? problem(scan.problems.design)
        : !scan.design.present
          ? 'not found'
          : n === 0
            ? 'found, with no frontmatter values; the proposal merges into it and never overwrites it'
            : `found, with ${n} frontmatter value${n === 1 ? '' : 's'}; the proposal merges them and never overwrites it`
    }`,
  );
  out.push('');

  out.push('## Raw values per file', '');
  const rows = new Map<string, { file: string; source: string; colors: Set<string>; dimensions: Set<string>; other: Set<string> }>();
  const collect = (values: readonly ImportedValue[], source: string) => {
    for (const v of values) {
      const key = `${v.file}\u0000${source}`;
      let row = rows.get(key);
      if (row === undefined) rows.set(key, (row = { file: v.file, source, colors: new Set(), dimensions: new Set(), other: new Set() }));
      const bucket = v.type === 'color' ? row.colors : v.type === 'dimension' ? row.dimensions : row.other;
      bucket.add(v.value); // a Set keeps first-seen order and costs O(1) a value
    }
  };
  for (const s of scan.sections) collect(s.values, s.platform);
  collect(scan.design.values, 'DESIGN.md frontmatter');
  if (rows.size === 0) out.push('No raw values were found.');
  else {
    out.push('| File | Platform | Colors | Dimensions | Other |', '| --- | --- | --- | --- | --- |');
    const sorted = [...rows.values()].sort((a, b) => byCodePoint(a.file, b.file) || byCodePoint(a.source, b.source));
    const cell = (vs: Set<string>) => [...vs].map(md).join(', ');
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

  out.push('## Next steps', '', `- Run ${codeSpan(`${cli} adopt --propose`)} to propose tokens from these values.`);
  const shared = sharedCustomPropertyPrefix(scan);
  const advice: readonly PrefixAdvice[] = defaultPrefix === undefined ? [] : typeof defaultPrefix === 'string' || defaultPrefix === null ? [{ prefix: defaultPrefix }] : defaultPrefix;
  const differing = shared === null ? [] : advice.filter((a) => a.prefix !== shared).sort((a, b) => byCodePoint(a.packageDir ?? '', b.packageDir ?? ''));
  if (shared !== null && differing.length > 0) {
    // --package-dir and --prefix are options of the import setup the developer runs next, with its required options
    // (review codex-2 H15): never printed as a command of their own, which the CLI would refuse
    const now = differing
      .map((a, i) => {
        const where = a.packageDir === undefined ? '' : ` for the package in ${codeSpan(a.packageDir)} (${codeSpan(`--package-dir ${shellWord(a.packageDir)}`)})`;
        if (a.prefix === null) return `${i === 0 ? 'The' : 'the'} import setup can't derive a token prefix${where}`;
        return i === 0 ? `By default, the import setup names the generated ones ${codeSpan(`--${a.prefix}-…`)}${where}` : `${codeSpan(`--${a.prefix}-…`)}${where}`;
      })
      .join('; ');
    const required = ADOPT_PHASES.import.required!.map((o) => codeSpan(flagOf(o)));
    const takes = `${required.slice(0, -1).join(', ')} and ${required.at(-1)}`;
    out.push(
      `- The custom properties this scan found all start with ${codeSpan(`--${shared}-`)}. ${now}: to keep ${codeSpan(`--${shared}-…`)}, ` +
        `add the option ${codeSpan(`--prefix ${shared}`)} to ${codeSpan('adopt --import')} when you set the design system up (with ${takes}).`,
    );
  }
  out.push('');
  return out.join('\n');
}
