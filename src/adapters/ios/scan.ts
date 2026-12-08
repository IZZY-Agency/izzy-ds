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
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { locate, positions, type Located } from '../../check/json-locate.js';
import { markdownText as md } from '../../core/escape.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { ImportedValue, ScanSection } from '../../core/seams.js';
import { inSrgbGamut, toHex, type DtcgColor } from '../../tokens/color.js';
import type { IosDeps } from './deps.js';
import { CHECKER_PROTOCOL, spawnChecker } from './source/checker.js';
import { MAX_SWIFT_BYTES } from './source/inputs.js';
import { IosToolError } from './toolchain.js';

export const SCAN_CHUNK = 500; // Swift files per checker `scan` run, so one run stays well inside its timeout
const SKIP_DIRS: readonly string[] = ['.izzy-ds', '.build', 'DerivedData', 'Pods', 'node_modules'];
const CONTEXTS = ['color', 'spacing', 'size', 'radius', 'font size'] as const;
const NOT_IMPORTED = 'not imported';

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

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
  })
  .refine((f) => f.syntaxError === undefined || (f.values.length === 0 && f.skipped.length === 0), {
    message: 'a file with a syntax error must have no values',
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
function entryColor(entry: JsonObject): { hex: string } | { reason: string } {
  const color = entry['color'];
  if (!isObject(color)) return { reason: `no color; ${NOT_IMPORTED}` };
  if ('reference' in color || 'platform' in color) {
    return { reason: `a reference to the system colour ${String(color['reference'] ?? color['platform'])}, not a value; ${NOT_IMPORTED}` };
  }
  const space = color['color-space'];
  if (space === undefined) return { reason: `no color-space (actool reads it as Display P3, Xcode 27.0); ${NOT_IMPORTED}` };
  if (space !== 'srgb' && space !== 'display-p3') return { reason: `color-space ${String(space)} isn't read; ${NOT_IMPORTED}` };
  const comps = color['components'];
  if (!isObject(comps)) return { reason: `no components; ${NOT_IMPORTED}` };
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
  let where: Located;
  try {
    json = JSON.parse(text);
    where = locate(text);
  } catch (err) {
    return { values: [], unsupported: [skip(undefined, name, `not valid JSON (${(err as Error).message}); ${NOT_IMPORTED}`)] };
  }
  const colors = isObject(json) ? json['colors'] : undefined;
  if (!Array.isArray(colors)) return { values: [], unsupported: [skip(undefined, name, `no colors list; ${NOT_IMPORTED}`)] };
  const items = where.kind === 'object' && where.members.get('colors')?.kind === 'array' ? (where.members.get('colors') as { items: Located[] }).items : [];
  const lineOf = positions(text);
  const at = (i: number) => (items[i] === undefined ? undefined : lineOf(items[i]!.at).line);

  const universal: number[] = [];
  const variants: string[] = [];
  let light = false;
  for (const [i, entry] of colors.entries()) {
    if (!isObject(entry)) {
      variants.push(skip(at(i), name, `an entry that isn't an object; ${NOT_IMPORTED}`));
      continue;
    }
    const labels: [string, string][] = [];
    const idiom = entry['idiom'] ?? 'universal';
    if (idiom !== 'universal') labels.push(['idiom', `idiom ${String(idiom)}`]);
    const appearances = entry['appearances'];
    if (appearances !== undefined) {
      for (const a of Array.isArray(appearances) ? appearances : [appearances]) {
        const text = isObject(a) ? `${String(a['appearance'])} ${String(a['value'])}` : JSON.stringify(a);
        if (isObject(a) && a['appearance'] === 'luminosity' && a['value'] === 'light' && idiom === 'universal') light = true;
        labels.push(['appearance', text]);
      }
    }
    if (entry['locale'] !== undefined) labels.push(['locale', `locale ${String(entry['locale'])}`]);
    const gamut = entry['display-gamut'];
    if (gamut !== undefined && gamut !== 'sRGB') labels.push(['display-gamut', `display-gamut ${String(gamut)}`]);
    if (entry['subtype'] !== undefined) labels.push(['subtype', `subtype ${String(entry['subtype'])}`]);
    if (labels.length === 0) universal.push(i);
    else {
      const kind = VARIANT[labels[0]![0]]!;
      variants.push(skip(at(i), `${name} (${labels.map(([, t]) => t).join(', ')})`, `${kind}; the adoption proposal carries one value per colour, the Any Appearance entry; ${NOT_IMPORTED}`));
    }
  }
  if (light) {
    return { values: [], unsupported: [skip(undefined, name, `it has a light-appearance entry, which iOS shows in light mode instead of the Any Appearance entry; ${NOT_IMPORTED}`)] };
  }
  if (universal.length !== 1) {
    const why = universal.length === 0
      ? `no entry for every device and appearance (idiom universal, Any Appearance); ${NOT_IMPORTED}`
      : `${universal.length} entries for every device and appearance, so its value is ambiguous; ${NOT_IMPORTED}`;
    return { values: [], unsupported: [...variants, skip(undefined, name, why)] };
  }
  const i = universal[0]!;
  const read = entryColor(colors[i] as JsonObject);
  if ('reason' in read) return { values: [], unsupported: [skip(at(i), name, read.reason), ...variants] };
  const line = at(i);
  return { values: [{ type: 'color', value: read.hex, name, file, ...(line === undefined ? {} : { line }) }], unsupported: variants };
}

/** Every colour set under an `.xcassets` folder, named through the folders that provide a namespace. */
async function scanColorsets(root: string, files: string[]): Promise<Found & { count: number }> {
  const present = new Set(files);
  const namespace = new Map<string, boolean | string>(); // folder → provides a namespace, or why its Contents.json can't be read
  const providesNamespace = async (folder: string): Promise<boolean | string> => {
    if (!namespace.has(folder)) {
      const file = `${folder}/Contents.json`;
      let result: boolean | string = false;
      if (present.has(file)) {
        try {
          const json = JSON.parse(await readTextSafe(root, file)) as unknown;
          const props = isObject(json) ? json['properties'] : undefined;
          result = isObject(props) && props['provides-namespace'] === true;
        } catch (err) {
          result = `${file} can't be read (${(err as Error).message})`;
        }
      }
      namespace.set(folder, result);
    }
    return namespace.get(folder)!;
  };
  const out: Found & { count: number } = { values: [], unsupported: [], count: 0 };
  for (const file of files) {
    const segs = file.split('/');
    const catalog = segs.findIndex((s) => s.endsWith('.xcassets'));
    if (catalog === -1 || segs.at(-1) !== 'Contents.json' || segs.length < catalog + 3 || !segs.at(-2)!.endsWith('.colorset')) continue;
    out.count++;
    const setName = segs.at(-2)!.slice(0, -'.colorset'.length);
    const parts: string[] = [];
    let unknown: string | undefined;
    for (let k = catalog + 1; k < segs.length - 2; k++) {
      const ns = await providesNamespace(segs.slice(0, k + 1).join('/'));
      if (typeof ns === 'string') unknown ??= ns;
      else if (ns) parts.push(segs[k]!);
    }
    const name = [...parts, setName].join('/');
    if (unknown !== undefined) {
      out.unsupported.push(`${file} ${name}: its folder's ${unknown}, so its name is unknown; ${NOT_IMPORTED}`);
      continue;
    }
    let text: string;
    try {
      text = await readTextSafe(root, file);
    } catch (err) {
      out.unsupported.push(`${file} ${name}: can't be read (${(err as Error).message}); ${NOT_IMPORTED}`);
      continue;
    }
    const found = readColorset(file, name, text);
    out.values.push(...found.values);
    out.unsupported.push(...found.unsupported);
  }
  return out;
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
    } catch (err) {
      if (!(err instanceof IosToolError)) throw err;
      out.unsupported.push(`${plural(request.files.length, 'Swift file')} ${request.files.length === 1 ? 'was' : 'were'} not scanned: ${err.message}`);
      continue;
    }
    for (const file of request.files) {
      const a = answer[file]!;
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

  const links: string[] = [];
  const files = await expandRepoGlobs(root, ['**', '**/.swiftlint.yml'], [], { skipNames: SKIP_DIRS, links });
  const unsupported: string[] = links.map((l) => `${l}: a symbolic link; not followed`);

  // Xcode projects and workspaces (a workspace inside a project is the project's own), with their shared schemes.
  const containers = new Map<string, string[]>();
  for (const file of files) {
    const segs = file.split('/');
    const at = segs.findIndex((s) => s.endsWith('.xcodeproj') || s.endsWith('.xcworkspace'));
    if (at === -1) continue;
    const container = segs.slice(0, at + 1).join('/');
    if (!containers.has(container)) containers.set(container, []);
    const rest = segs.slice(at + 1);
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

  const sets = await scanColorsets(root, files);

  const swiftFiles: string[] = [];
  for (const f of files.filter((x) => x.endsWith('.swift'))) {
    const size = (await lstat(path.join(root, ...f.split('/')))).size;
    if (size > MAX_SWIFT_BYTES) unsupported.push(`${f}: larger than ${MAX_SWIFT_BYTES / 1024 / 1024} MiB; not scanned`);
    else swiftFiles.push(f);
  }
  const swift = await scanSwift(root, swiftFiles, deps);

  unsupported.push(...sets.unsupported, ...swift.unsupported);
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
    "- Schemes Xcode creates automatically aren't stored in the project, so they aren't listed.",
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
  );

  return { platform: 'ios', markdown: `${lines.join('\n')}\n`, values: [...sets.values, ...swift.values], unsupported };
}
