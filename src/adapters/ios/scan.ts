// Adoption scan for an existing iOS project (Plan 5 Task 9). Read-only: it reports what the files hold and writes
// nothing, not even under .izzy-ds/ (the checker's request goes on stdin). It never imports a value it can't read
// exactly, and lists every value it skips with its file, line and reason.
//
// - Colour sets are read here. A set's value is its one entry for every device and appearance (idiom universal, no
//   appearances, locale, display gamut or subtype: Xcode's "Any Appearance" well); every other entry is listed. A set
//   with a light-appearance entry is skipped: iOS shows that entry, not the Any Appearance one, in light mode
//   (developer.apple.com, "Specifying your app's color scheme"). Component forms are read the way actool reads them
//   (measured on Xcode 27.0 with actool and assetutil, test/fixtures/ios/scan/README.md): a string with a dot is 0-1, a
//   string of digits or `0x..` is 0-255, a JSON number is 0-1.
// - Swift literals come from the checker's `scan` (native/ios/IzzyDSSwiftCheck, Scan.swift), in chunks of SCAN_CHUNK
//   files. Its answer is untrusted text: parsed with a strict schema, and it must answer for exactly the files it was
//   asked about.
// - Xcode projects, workspaces and their shared schemes are listed by path. `xcodebuild -list` isn't run: it writes into
//   the project (Plan 5 Task 9, dated note), so targets aren't listed.
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { scanGapText } from '../../check/gaps.js';
import { locate, positions, type Located } from '../../check/json-locate.js';
import { markdownText as md } from '../../core/escape.js';
import { walkRepo, type RepoGap } from '../../core/glob.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { isRepoPath, readBytesCapped, readTextSafe } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { inSrgbGamut, toHex, type DtcgColor } from '../../tokens/color.js';
import type { IosDeps } from './deps.js';
import { CHECKER_PROTOCOL, spawnChecker } from './source/checker.js';
import { MAX_SWIFT_BYTES } from './source/inputs.js';
import { IosToolError } from './toolchain.js';

export const SCAN_CHUNK = 500; // Swift files per checker `scan` run, so one run stays well inside its timeout
// Not the project's own source, skipped by name at every depth: izzy-ds's own folders (`.izzy-ds`: a consumer's home
// mirror, the test kit, the tools package, the caches; OUTPUT_DIR: a home's generated token packages), build output and
// dependencies.
const SKIP_DIRS: readonly string[] = ['.izzy-ds', OUTPUT_DIR, '.build', 'DerivedData', 'Pods', 'node_modules'];
/** The Xcode project or workspace a path lies in (a workspace inside a project is the project's own): any file shows it. */
function containerOf(file: string): string | undefined {
  const segs = file.split('/');
  const at = segs.findIndex((s) => s.endsWith('.xcodeproj') || s.endsWith('.xcworkspace'));
  return at === -1 ? undefined : segs.slice(0, at + 1).join('/');
}
// The other files the scan reads or lists, by path.
const SCANNED = /\.(?:swift|xcstrings|strings|stringsdict)$|(?:^|\/)\.swiftlint\.yml$|\.xcassets\/(?:.*\/)?[^/]*\.colorset\/Contents\.json$/s;
// A file of either kind whose name no repo path can hold is a gap of the scan's walk.
const scanned = (file: string): boolean => SCANNED.test(file) || containerOf(file) !== undefined;
const CONTEXTS = ['color', 'spacing', 'size', 'radius', 'font size'] as const;
const NOT_IMPORTED = 'not imported';
const MAX_ASSET_BYTES = 1024 * 1024; // a colour set's or a folder's Contents.json; Xcode writes a few hundred bytes
const MAX_FAILED_PATHS = 20; // the paths a failed checker run names

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const errorCode = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err as Error).message.split('\n')[0]!;
/** Appends one by one: `push(...many)` throws past the engine's argument limit. */
const append = <T>(into: T[], items: readonly T[]): void => {
  for (const item of items) into.push(item);
};

// ---------------------------------------------------------------------------------------------------------------
// The checker's answer

export interface ScanRequest { version: 1; root: string; files: string[] }

const line = z.number().int().positive();
const unit = z.number().min(0).max(1);
const scanValueSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('dimension'),
    context: z.enum(['spacing', 'size', 'radius', 'font size']),
    line,
    value: z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?px$/),
  }),
  z.strictObject({
    type: z.literal('color'),
    context: z.literal('color'),
    line,
    color: z.strictObject({ colorSpace: z.enum(['srgb', 'display-p3']), components: z.tuple([unit, unit, unit]), alpha: unit }),
  }),
]);
const scanFileSchema = z
  .strictObject({
    values: z.array(scanValueSchema),
    skipped: z.array(z.strictObject({ line, reason: z.string().min(1), snippet: z.string() })),
    disableComments: z.number().int().nonnegative(),
    uikitView: z.boolean(),
    syntaxError: line.optional(),
    error: z.string().min(1).optional(),
  })
  .refine((f) => f.syntaxError === undefined || (f.values.length === 0 && f.skipped.length === 0), {
    message: 'a file with a syntax error must have no values',
  })
  .refine((f) => f.error === undefined || (f.syntaxError === undefined && f.values.length === 0 && f.skipped.length === 0 && f.disableComments === 0 && !f.uikitView), {
    message: 'a file that was not scanned must have nothing else',
  });
const scanResponseSchema = z.strictObject({ version: z.literal(CHECKER_PROTOCOL), files: z.record(z.string(), scanFileSchema) });
type ScanFileAnswer = z.infer<typeof scanFileSchema>;

/** The checker's answer, checked against the request: it answers for every requested file, and for no other. */
export function readScanResponse(raw: unknown, request: ScanRequest): Record<string, ScanFileAnswer> {
  const parsed = scanResponseSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new IosToolError('checker', `the Swift checker's answer does not match its contract (at ${issue.path.join('.') || 'the top'}: ${issue.message})`);
  }
  const files = parsed.data.files;
  const asked = new Set(request.files);
  const stray = Object.keys(files).find((f) => !asked.has(f));
  if (stray !== undefined) throw new IosToolError('checker', `the Swift checker answered about ${JSON.stringify(stray)}, which it was not asked about`);
  const missing = request.files.filter((f) => !Object.hasOwn(files, f));
  if (missing.length > 0) {
    throw new IosToolError('checker', `the Swift checker did not report on ${JSON.stringify(missing[0])}${missing.length > 1 ? ` and ${missing.length - 1} more files` : ''}, so izzy-ds can't tell it was scanned`);
  }
  return files;
}

/** A colour as written, to hex with the kit's colour code; a Display P3 colour outside sRGB is not converted. */
function colorHex(c: DtcgColor): { hex: string } | { reason: string } {
  if (c.colorSpace === 'display-p3' && !inSrgbGamut(c)) {
    return { reason: `a Display P3 colour outside the sRGB gamut; the adoption proposal holds sRGB hex, and mapping it would change it; ${NOT_IMPORTED}` };
  }
  return { hex: toHex(c) };
}

// ---------------------------------------------------------------------------------------------------------------
// Colour sets

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

// The asset fields this scan reads, type-checked before use or print (review codex-1, N19). Other keys are ignored.
const contentsSchema = z.object({ colors: z.array(z.unknown()) });
const entrySchema = z.object({
  idiom: z.string().optional(),
  appearances: z.array(z.object({ appearance: z.string(), value: z.string() })).optional(),
  locale: z.string().optional(),
  'display-gamut': z.string().optional(),
  subtype: z.string().optional(),
  color: z.unknown().optional(),
});
const colorSchema = z.object({
  reference: z.string().optional(),
  platform: z.string().optional(),
  'color-space': z.string().optional(),
  components: z.record(z.string(), z.unknown()).optional(),
});
const namespaceSchema = z.object({ properties: z.object({ 'provides-namespace': z.boolean().optional() }).optional() });
const where = (issue: z.core.$ZodIssue): string => `at ${issue.path.join('.') || 'the top'}: ${issue.message}`;

/** A Contents.json: at most MAX_ASSET_BYTES, decoded strictly as UTF-8; or why it can't be read. */
async function readAsset(root: string, file: string): Promise<{ text: string } | { reason: string }> {
  let read: { bytes: Uint8Array; tooLarge: boolean };
  try {
    read = await readBytesCapped(root, file, MAX_ASSET_BYTES);
  } catch (err) {
    return { reason: `can't be read (${errorCode(err)})` };
  }
  if (read.tooLarge) return { reason: `larger than ${MAX_ASSET_BYTES / 1024 / 1024} MiB` };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(read.bytes) };
  } catch {
    return { reason: 'not valid UTF-8' };
  }
}

/** One component as actool reads it (measured on Xcode 27.0), or why it isn't read. */
function component(label: string, raw: unknown): number | string {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : `${label} ${raw} is outside 0-1`;
  if (typeof raw !== 'string') return `${label} isn't a number or a string`;
  const shown = JSON.stringify(raw);
  if (/^0[xX][0-9a-fA-F]{1,2}$/.test(raw)) return Number.parseInt(raw.slice(2), 16) / 255;
  if (/^[0-9]+$/.test(raw)) {
    const n = Number(raw);
    return n <= 255 ? n / 255 : `${label} ${shown} is outside 0-255`;
  }
  if (/^(?:[0-9]+\.[0-9]*|\.[0-9]+)$/.test(raw)) {
    const n = Number(raw);
    return n <= 1 ? n : `${label} ${shown} is outside 0-1`;
  }
  return `${label} ${shown} isn't a form Xcode writes`;
}

/** The value of one colour entry, or why it isn't read. */
function entryColor(raw: unknown): { hex: string } | { reason: string } {
  if (!isObject(raw)) return { reason: `no color; ${NOT_IMPORTED}` };
  const parsed = colorSchema.safeParse(raw);
  if (!parsed.success) return { reason: `a colour whose fields aren't the types Xcode writes (${where(parsed.error.issues[0]!)}); ${NOT_IMPORTED}` };
  const color = parsed.data;
  if (color.reference !== undefined || color.platform !== undefined) {
    return { reason: `a reference to the system colour ${color.reference ?? color.platform}, not a value; ${NOT_IMPORTED}` };
  }
  const space = color['color-space'];
  if (space === undefined) return { reason: `no color-space (actool reads it as Display P3, Xcode 27.0); ${NOT_IMPORTED}` };
  if (space !== 'srgb' && space !== 'display-p3') return { reason: `color-space ${space} isn't read; ${NOT_IMPORTED}` };
  const comps = color.components;
  if (comps === undefined) return { reason: `no components; ${NOT_IMPORTED}` };
  const keys = Object.keys(comps).sort();
  if (keys.join() !== 'alpha,blue,green,red') return { reason: `components ${keys.join(', ')} aren't red, green, blue and alpha; ${NOT_IMPORTED}` };
  const read: number[] = [];
  for (const label of ['red', 'green', 'blue', 'alpha']) {
    const v = component(label, comps[label]);
    if (typeof v === 'string') return { reason: `${v}; ${NOT_IMPORTED}` };
    read.push(v);
  }
  return colorHex({ colorSpace: space, components: read.slice(0, 3), alpha: read[3]! });
}

const VARIANT: Record<string, string> = {
  appearance: 'an appearance variant',
  locale: 'a localised variant',
  idiom: 'a device variant',
  'display-gamut': 'a display-gamut variant',
  subtype: 'a device variant',
};

interface Found { values: ImportedValue[]; unsupported: string[] }

/** One colour set's Contents.json. */
function readColorset(file: string, name: string, text: string): Found {
  const skip = (at: number | undefined, label: string, reason: string) =>
    `${file}${at === undefined ? '' : `:${at}`} ${label}: ${reason}`;
  let json: unknown;
  let located: Located;
  try {
    json = JSON.parse(text);
    located = locate(text);
  } catch (err) {
    return { values: [], unsupported: [skip(undefined, name, `not valid JSON (${(err as Error).message}); ${NOT_IMPORTED}`)] };
  }
  const contents = contentsSchema.safeParse(json);
  if (!contents.success) return { values: [], unsupported: [skip(undefined, name, `no colors list; ${NOT_IMPORTED}`)] };
  const colors = contents.data.colors;
  const items = located.kind === 'object' && located.members.get('colors')?.kind === 'array' ? (located.members.get('colors') as { items: Located[] }).items : [];
  const lineOf = positions(text);
  const at = (i: number) => (items[i] === undefined ? undefined : lineOf(items[i]!.at).line);

  const universal: number[] = [];
  const variants: string[] = [];
  let light = false;
  let malformed = false;
  for (const [i, raw] of colors.entries()) {
    if (!isObject(raw)) {
      variants.push(skip(at(i), name, `an entry that isn't an object; ${NOT_IMPORTED}`));
      malformed = true;
      continue;
    }
    const parsed = entrySchema.safeParse(raw);
    if (!parsed.success) {
      variants.push(skip(at(i), name, `an entry whose fields aren't the types Xcode writes (${where(parsed.error.issues[0]!)}); ${NOT_IMPORTED}`));
      malformed = true;
      continue;
    }
    const entry = parsed.data;
    const labels: [string, string][] = [];
    const idiom = entry.idiom ?? 'universal';
    if (idiom !== 'universal') labels.push(['idiom', `idiom ${idiom}`]);
    for (const a of entry.appearances ?? []) {
      if (a.appearance === 'luminosity' && a.value === 'light' && idiom === 'universal') light = true;
      labels.push(['appearance', `${a.appearance} ${a.value}`]);
    }
    if (entry.locale !== undefined) labels.push(['locale', `locale ${entry.locale}`]);
    // Any display-gamut key, sRGB too: an iPhone's display shows the Display P3 entry, so a gamut-qualified entry is
    // never the colour in use everywhere (review codex-1, N06).
    const gamut = entry['display-gamut'];
    if (gamut !== undefined) labels.push(['display-gamut', `display-gamut ${gamut}`]);
    if (entry.subtype !== undefined) labels.push(['subtype', `subtype ${entry.subtype}`]);
    if (labels.length === 0) universal.push(i);
    else {
      const kind = VARIANT[labels[0]![0]]!;
      variants.push(skip(at(i), `${name} (${labels.map(([, t]) => t).join(', ')})`, `${kind}; the adoption proposal carries one value per colour, the Any Appearance entry; ${NOT_IMPORTED}`));
    }
  }
  // An entry that can't be read may be the one iOS shows (a light override, say): the set is withheld whole
  // (review codex-2, M06).
  if (malformed) {
    variants.push(skip(undefined, name, `an entry can't be read, so the colour in use can't be established; ${NOT_IMPORTED}`));
    return { values: [], unsupported: variants };
  }
  if (light) {
    variants.push(skip(undefined, name, `it has a light-appearance entry, which iOS shows in light mode instead of the Any Appearance entry; ${NOT_IMPORTED}`));
    return { values: [], unsupported: variants };
  }
  if (universal.length !== 1) {
    const why = universal.length === 0
      ? `no entry for every device and appearance (idiom universal, Any Appearance); ${NOT_IMPORTED}`
      : `${universal.length} entries for every device and appearance, so its value is ambiguous; ${NOT_IMPORTED}`;
    variants.push(skip(undefined, name, why));
    return { values: [], unsupported: variants };
  }
  const i = universal[0]!;
  const read = entryColor((colors[i] as JsonObject)['color']);
  if ('reason' in read) return { values: [], unsupported: [skip(at(i), name, read.reason), ...variants] };
  const line = at(i);
  return { values: [{ type: 'color', value: read.hex, name, file, ...(line === undefined ? {} : { line }) }], unsupported: variants };
}

/** undefined when nothing is at `file`; otherwise why it isn't read (it isn't a regular file, or can't be checked). */
async function nonFileKind(root: string, file: string): Promise<string | undefined> {
  let regular: boolean;
  try {
    regular = (await lstat(path.join(root, ...file.split('/')))).isFile();
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? undefined : `can't be checked (${errorCode(err)})`;
  }
  return regular ? 'appeared during the scan' : 'is not a regular file';
}

/**
 * Every colour set under an `.xcassets` folder, named through the folders that provide a namespace. `colorsets` are the
 * `*.colorset` folders found on disk, whatever they hold (review codex-1, N12); `files`, `links` and `gaps` are the walk's:
 * of a set in a folder the walk could not look at, nothing more is said.
 */
async function scanColorsets(root: string, colorsets: string[], files: string[], links: string[], gaps: readonly RepoGap[]): Promise<Found & { count: number }> {
  const present = new Set(files);
  const linked = new Set(links);
  // folder → provides a namespace, or why its Contents.json can't be read (so the names below it are unknown, N08)
  const namespace = new Map<string, boolean | string>();
  const providesNamespace = async (folder: string): Promise<boolean | string> => {
    if (!namespace.has(folder)) {
      const file = `${folder}/Contents.json`;
      let result: boolean | string = false;
      // Not walked as a file or a link: absent, or there as something else (a folder, a pipe), which is never read and
      // makes the names below unknown (review codex-2, M05).
      const kind = linked.has(file) || present.has(file) ? undefined : await nonFileKind(root, file);
      if (linked.has(file)) result = `${file} is a symbolic link`;
      else if (kind !== undefined) result = `${file} ${kind}`;
      else if (present.has(file)) {
        const read = await readAsset(root, file);
        if ('reason' in read) result = `${file} ${read.reason}`;
        else {
          let json: unknown;
          try {
            json = JSON.parse(read.text);
          } catch (err) {
            json = err;
          }
          const parsed = json instanceof Error ? undefined : namespaceSchema.safeParse(json);
          if (parsed === undefined) result = `${file} is not valid JSON`;
          else if (!parsed.success) result = `${file} is not in the form Xcode writes (${where(parsed.error.issues[0]!)})`;
          else result = parsed.data.properties?.['provides-namespace'] === true;
        }
      }
      namespace.set(folder, result);
    }
    return namespace.get(folder)!;
  };
  const out: Found & { count: number } = { values: [], unsupported: [], count: 0 };
  for (const dir of colorsets) {
    const segs = dir.split('/');
    const catalog = segs.findIndex((s) => s.endsWith('.xcassets'));
    out.count++;
    if (gaps.some((g) => dir === g.path || dir.startsWith(`${g.path}/`))) continue; // whether it has a Contents.json is not known
    const setName = segs.at(-1)!.slice(0, -'.colorset'.length);
    const file = `${dir}/Contents.json`;
    try {
      const parts: string[] = [];
      let unknown: string | undefined;
      for (let k = catalog + 1; k < segs.length - 1; k++) {
        const ns = await providesNamespace(segs.slice(0, k + 1).join('/'));
        if (typeof ns === 'string') unknown ??= ns;
        else if (ns) parts.push(segs[k]!);
      }
      const name = [...parts, setName].join('/');
      if (unknown !== undefined) {
        out.unsupported.push(`${file} ${name}: its folder's ${unknown}, so its name is unknown; ${NOT_IMPORTED}`);
        continue;
      }
      if (linked.has(file)) continue; // listed with the links
      if (!present.has(file)) {
        out.unsupported.push(`${dir} ${name}: no Contents.json; ${NOT_IMPORTED}`);
        continue;
      }
      const read = await readAsset(root, file);
      if ('reason' in read) {
        out.unsupported.push(`${file} ${name}: ${read.reason}; ${NOT_IMPORTED}`);
        continue;
      }
      const found = readColorset(file, name, read.text);
      append(out.values, found.values);
      append(out.unsupported, found.unsupported);
    } catch (err) {
      // one malformed set is one listed entry; the rest of the scan goes on (N19)
      out.unsupported.push(`${file} ${setName}: can't be read (${errorCode(err)}); ${NOT_IMPORTED}`);
    }
  }
  return out;
}

/**
 * The `*.colorset` folders in the asset catalogs, one with no Contents.json too (N12): the walk answers files, so the same
 * folders are listed again for these alone. Like the walk, it skips SKIP_DIRS, names that start with a dot (`**` doesn't
 * match them) and links, and never reads a file. A folder that can't be listed, the root too, is skipped here, as the
 * walk's gaps have named it. `odd`: the topmost part no repo path can hold of a set's path; the walk names it only where
 * the set holds a file.
 */
async function listColorsets(root: string): Promise<{ colorsets: string[]; odd: string[] }> {
  const colorsets: string[] = [];
  const oddParts = new Set<string>();
  const pending: { rel: string; inCatalog: boolean; odd?: string }[] = [{ rel: '', inCatalog: false }];
  while (pending.length > 0) {
    const { rel: dir, inCatalog, odd: oddAbove } = pending.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(dir === '' ? root : path.join(root, ...dir.split('/')), { withFileTypes: true });
    } catch (err) {
      if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      continue;
    }
    for (const e of entries) {
      const rel = dir === '' ? e.name : `${dir}/${e.name}`;
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.includes(e.name)) continue;
      const odd = oddAbove ?? (isRepoPath(rel) ? undefined : rel);
      if (inCatalog && e.name.endsWith('.colorset')) {
        if (odd === undefined) colorsets.push(rel);
        else oddParts.add(odd);
      }
      pending.push({ rel, inCatalog: inCatalog || e.name.endsWith('.xcassets'), ...(odd === undefined ? {} : { odd }) });
    }
  }
  return { colorsets: colorsets.sort(byCodePoint), odd: [...oddParts] };
}

// ---------------------------------------------------------------------------------------------------------------
// Swift literals

interface SwiftScan extends Found {
  counts: Map<string, number>;
  disableComments: number;
  uikit: string[];
  scanned: number;
  runs: number;
}

/**
 * The lines of a Swift file as the checker counts them (swift-syntax: LF, CRLF and a lone CR each end a line, and the
 * end of the file is on the line after the last break), so a reported line must be in 1…lines (N14).
 */
async function swiftLines(root: string, file: string): Promise<number> {
  const { bytes, tooLarge } = await readBytesCapped(root, file, MAX_SWIFT_BYTES);
  if (tooLarge) throw new Error(`larger than ${MAX_SWIFT_BYTES / 1024 / 1024} MiB`);
  let lines = 1;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) lines++;
    else if (bytes[i] === 0x0d) {
      lines++;
      if (bytes[i + 1] === 0x0a) i++;
    }
  }
  return lines;
}

/** Every line the checker gives for a file lies inside it, or the run's answer is refused. */
async function checkLines(root: string, files: string[], answer: Record<string, ScanFileAnswer>): Promise<void> {
  for (const file of files) {
    const a = answer[file]!;
    const reported = [...a.values.map((v) => v.line), ...a.skipped.map((s) => s.line), ...(a.syntaxError === undefined ? [] : [a.syntaxError])];
    if (reported.length === 0) continue;
    let lines: number;
    try {
      lines = await swiftLines(root, file);
    } catch (err) {
      throw new IosToolError('checker', `izzy-ds can't read ${file} to check the lines of the Swift checker's answer (${errorCode(err)})`);
    }
    const outside = reported.find((n) => n > lines);
    if (outside !== undefined) {
      throw new IosToolError('checker', `the Swift checker's answer names line ${outside} of ${file}, which has ${lines} lines`);
    }
  }
}

/** The files of a failed run: the reason once, then at most MAX_FAILED_PATHS paths (N13). */
function failedRun(files: string[], reason: string): string {
  const shown = files.slice(0, MAX_FAILED_PATHS).join(', ');
  const more = files.length > MAX_FAILED_PATHS ? `, and ${files.length - MAX_FAILED_PATHS} more files of this run` : '';
  return `${plural(files.length, 'Swift file')} ${files.length === 1 ? 'was' : 'were'} not scanned: ${reason}; the files: ${shown}${more}`;
}

async function scanSwift(root: string, files: string[], deps: IosDeps): Promise<SwiftScan> {
  const out: SwiftScan = { values: [], unsupported: [], counts: new Map(CONTEXTS.map((c) => [c, 0])), disableComments: 0, uikit: [], scanned: 0, runs: 0 };
  if (files.length === 0) return out;
  const realRoot = await realpath(root);
  for (let i = 0; i < files.length; i += SCAN_CHUNK) {
    const request: ScanRequest = { version: CHECKER_PROTOCOL, root: realRoot, files: files.slice(i, i + SCAN_CHUNK) };
    out.runs++;
    let answer: Record<string, ScanFileAnswer>;
    try {
      answer = readScanResponse(await spawnChecker('scan', ['--request', '-'], deps, root, JSON.stringify(request)), request);
      await checkLines(root, request.files, answer);
    } catch (err) {
      if (!(err instanceof IosToolError)) throw err;
      out.unsupported.push(failedRun(request.files, err.message));
      continue;
    }
    for (const file of request.files) {
      const a = answer[file]!;
      if (a.error !== undefined) {
        out.unsupported.push(`${file}: ${a.error}; not scanned`);
        continue;
      }
      out.scanned++;
      out.disableComments += a.disableComments;
      if (a.uikitView) out.uikit.push(file);
      if (a.syntaxError !== undefined) {
        out.unsupported.push(`${file}:${a.syntaxError}: the file doesn't parse (a syntax error here); no value read from it`);
        continue;
      }
      for (const v of a.values) {
        if (v.type === 'dimension') out.values.push({ type: 'dimension', value: v.value, file, line: v.line });
        else {
          const read = colorHex({ colorSpace: v.color.colorSpace, components: v.color.components, alpha: v.color.alpha });
          if ('reason' in read) {
            out.unsupported.push(`${file}:${v.line} ${read.reason}`);
            continue;
          }
          out.values.push({ type: 'color', value: read.hex, file, line: v.line });
        }
        out.counts.set(v.context, out.counts.get(v.context)! + 1);
      }
      for (const s of a.skipped) out.unsupported.push(`${file}:${s.line} ${s.snippet}: ${s.reason}`);
    }
  }
  out.values.sort((a, b) => byCodePoint(a.file, b.file) || a.line! - b.line!);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The scan

export async function scanIos(root: string, deps: IosDeps): Promise<ScanSection> {
  // The checker is a macOS binary.
  if (deps.os !== 'darwin') return { platform: 'ios', markdown: '', values: [], unsupported: ['iOS scan needs macOS'] };

  const { files, links, gaps } = await walkRepo(root, ['**', '**/.swiftlint.yml'], [], { skipNames: SKIP_DIRS, keep: (f) => isRepoPath(f) || scanned(f) });
  const { colorsets, odd } = await listColorsets(root);
  const notScanned: RepoGap[] = [...gaps, ...odd.filter((p) => !gaps.some((g) => g.path === p)).map((p) => ({ path: p, kind: 'folder' as const, why: 'name' as const }))];
  const unsupported: string[] = [
    ...links.map((l) => `${l}: a symbolic link; not followed`),
    ...notScanned.sort((a, b) => byCodePoint(a.path, b.path)).map(scanGapText),
  ];

  // Xcode projects and workspaces (a workspace inside a project is the project's own), with their shared schemes.
  const containers = new Map<string, string[]>();
  for (const file of files) {
    const container = containerOf(file);
    if (container === undefined) continue;
    if (!containers.has(container)) containers.set(container, []);
    const rest = file.slice(container.length + 1).split('/');
    if (rest.length === 3 && rest[0] === 'xcshareddata' && rest[1] === 'xcschemes' && rest[2]!.endsWith('.xcscheme')) {
      containers.get(container)!.push(rest[2]!.slice(0, -'.xcscheme'.length));
    }
  }

  const catalogs = files.filter((f) => f.endsWith('.xcstrings'));
  for (const f of files) {
    if (f.endsWith('.strings')) unsupported.push(`${f}: a legacy .strings file; izzy-ds checks String Catalogs (.xcstrings) only`);
    else if (f.endsWith('.stringsdict')) unsupported.push(`${f}: a legacy .stringsdict file; izzy-ds checks String Catalogs (.xcstrings) only`);
  }

  const lintConfigs: string[] = [];
  for (const f of files.filter((x) => x === '.swiftlint.yml' || x.endsWith('/.swiftlint.yml'))) {
    try {
      const config = parseYaml(await readTextSafe(root, f)) as unknown;
      const baseline = isObject(config) ? config['baseline'] : undefined;
      lintConfigs.push(typeof baseline === 'string'
        ? `- ${md(f)} (baseline: ${md(baseline)}): izzy-ds runs SwiftLint without it; its findings reach the izzy-ds baseline during adopt`
        : `- ${md(f)} (no baseline)`);
    } catch (err) {
      lintConfigs.push(`- ${md(f)}: can't be read (${md((err as Error).message.split('\n')[0]!)})`);
    }
  }

  const sets = await scanColorsets(root, colorsets, files, links, gaps);

  const swiftFiles: string[] = [];
  for (const f of files.filter((x) => x.endsWith('.swift'))) {
    let size: number;
    try {
      size = (await lstat(path.join(root, ...f.split('/')))).size;
    } catch (err) {
      unsupported.push(`${f}: it can't be read (${errorCode(err)}); not scanned`); // gone or unreadable since the walk (N17)
      continue;
    }
    if (size > MAX_SWIFT_BYTES) unsupported.push(`${f}: larger than ${MAX_SWIFT_BYTES / 1024 / 1024} MiB; not scanned`);
    else swiftFiles.push(f);
  }
  const swift = await scanSwift(root, swiftFiles, deps);

  append(unsupported, sets.unsupported);
  append(unsupported, swift.unsupported);
  if (swift.uikit.length > 0) {
    unsupported.push(`UIKit views are not checked in v1 (${plural(swift.uikit.length, 'file')}: ${swift.uikit.join(', ')})`);
  }

  const lines: string[] = ['### Xcode projects and workspaces', ''];
  const sorted = [...containers].sort(([a], [b]) => byCodePoint(a, b));
  if (sorted.length === 0) lines.push('- None found');
  for (const [container, schemes] of sorted) {
    const list = schemes.sort(byCodePoint).map(md).join(', ');
    lines.push(`- ${md(container)} (shared schemes: ${list === '' ? 'none' : list})`);
  }
  lines.push(
    '- Shared scheme files found on disk, by name under their project or workspace; schemes Xcode creates automatically are not stored and are not listed.',
    "- Targets aren't listed: izzy-ds can't read project.pbxproj in this version.",
    '',
    '### Strings',
    '',
    `- String Catalogs: ${catalogs.length === 0 ? 'none' : catalogs.length}`,
    ...catalogs.map((c) => `- ${md(c)}`),
    '',
    '### SwiftLint',
    '',
    ...(lintConfigs.length === 0 ? ['- No .swiftlint.yml'] : lintConfigs),
    `- swiftlint:disable comments: ${swift.disableComments}`,
    '',
    '### Raw values',
    '',
    `- Colour sets: ${sets.count} (${sets.values.length} imported)`,
    `- Swift files scanned: ${swift.scanned} (in ${plural(swift.runs, 'checker run')} of at most ${SCAN_CHUNK} files)`,
    '- Swift literals per context:',
    ...CONTEXTS.map((c) => `- ${c}: ${swift.counts.get(c)!}`),
    '- Every value not imported is listed with its file, line and reason.',
    '- Values are read from the source text: a project\'s own type or function named like a framework one (Color, VStack, padding) is read the same way.',
    '- UIKit view files are found by class name: a class in a file that imports UIKit whose superclass is one of UIKit\'s view or view-controller classes, or is named like one (…View, …ViewController, …Cell, …Control).',
    '- Files and folders whose name starts with a dot are not read (but .swiftlint.yml), as the check does not read them with its default iOS source glob `**/*.swift`.',
  );

  const values: ImportedValue[] = [];
  append(values, sets.values);
  append(values, swift.values);
  return { platform: 'ios', markdown: `${lines.join('\n')}\n`, values, unsupported };
}
