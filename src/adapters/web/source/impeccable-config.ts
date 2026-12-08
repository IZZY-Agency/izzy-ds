// impeccable's effective detector config and what it hides, mirrored from the engine izzy-ds runs: impeccable 4.7.0's
// native engine 0.1.16 (github.com/pbakaus/impeccable, tag engine-v0.1.16, crates/detect/src/config.rs). The runner
// reports every ignore it finds rather than honouring it, so the mirror has to agree with the engine on which config
// keys count, how two files and their sections merge, how values are normalised and what each ignore matches.
//
// The engine reads `.impeccable/config.json`, then `.impeccable/config.local.json`, from its working directory (the
// repo root). In each, the `hook` section applies before the `detector` section, and every other key is ignored. A
// later `designSystem` object replaces the earlier setting; `ignoreRules` and `ignoreFiles` append (deduplicated by the
// entry's text); an `ignoreValues` entry with the same rule, value and files replaces the earlier one in place.
// Rule ids compare after trimming and lower-casing, with no wildcards. A file that is missing, a directory, not JSON or
// not an object is skipped, as the engine skips it.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { readTextSafe } from '../../../core/safe-fs.js';
import { lineOf, lineStarts } from './lines.js';
import { compileTerms, literal, type Atom, type LinearPattern, type Term } from './linear-glob.js';

export const CONFIG_FILES = ['.impeccable/config.json', '.impeccable/config.local.json'] as const;
const SECTIONS = ['hook', 'detector'] as const;

/** Where a config entry sits: its file (repo-relative), its JSON path, its 1-based line (when found) and its JSON. */
export interface EntryAt {
  file: string;
  selector: string; // `detector.ignoreRules[0]`
  line: number | undefined;
  raw: unknown;
}
export interface RuleEntry { kind: 'ignoreRules'; rule: string; at: EntryAt } // rule: normalised
export interface FileEntry { kind: 'ignoreFiles'; glob: string; pattern: LinearPattern | null; at: EntryAt } // pattern: null when the engine can't compile it
export interface ValueEntry {
  kind: 'ignoreValues';
  rule: string; // normalised, as the value
  value: string;
  files: string[] | null;
  reason?: string;
  at: EntryAt;
}
export type ConfigEntry = RuleEntry | FileEntry | ValueEntry;
export interface Extension { ext: string; engine: 'html' | 'text'; at?: EntryAt } // at: where it is configured

export interface EffectiveConfig {
  ignoreRules: RuleEntry[];
  ignoreFiles: FileEntry[];
  ignoreValues: ValueEntry[];
  designSystemOff: EntryAt | null; // where `designSystem.enabled: false` takes effect; null when DESIGN.md checks run
  extensions: Extension[];
}

/** A config file the engine would read that izzy-ds can't read inside the repo: impeccable isn't run. */
export class ImpeccableConfigError extends Error {
  constructor(file: string, cause: unknown) {
    super(`impeccable would read ${file}, which izzy-ds can't read inside the repo (${cause instanceof Error ? cause.message : String(cause)}); izzy-ds doesn't run impeccable`);
    this.name = 'ImpeccableConfigError';
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;

// JS `String(value)` as the engine computes it for a JSON value (util.rs js_string).
function jsString(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.map(jsString).join(',');
  if (typeof v === 'object') return '[object Object]';
  return String(v);
}
// JS `String(value || '')` (config.rs js_string_or_empty).
const jsStringOrEmpty = (v: unknown): string => (v === null || v === false || v === 0 || v === undefined ? '' : jsString(v));

/** normalizeIgnoreRule: trimmed, lower-cased. */
export const normalizeRule = (rule: string): string => rule.trim().toLowerCase();
/** normalizeIgnoreValue: trimmed, edge quotes dropped, `+` as a space, whitespace runs as one space, lower-cased. */
const normalizeValue = (value: string): string => cleanValue(value).toLowerCase();
// cleanIgnoreValueDisplay: normalizeIgnoreValue without the lower-casing.
const cleanValue = (value: string): string => value.trim().replace(/^["']|["']$/g, '').replaceAll('+', ' ').replace(/\s+/g, ' ');

// ---- reading ----

// The offset of every value in a JSON text (valid JSON: JSON.parse read it first), by its path. A duplicate key's last
// occurrence wins, as in JSON.parse.
function jsonOffsets(text: string): Map<string, number> {
  const out = new Map<string, number>();
  let i = 0;
  const ws = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++;
  };
  const str = (): string => {
    const start = i++;
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (at: string): void => {
    ws();
    out.set(at, i);
    const c = text[i];
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      i++;
      ws();
      for (let n = 0; text[i] !== close; n++) {
        if (c === '{') {
          const key = str();
          ws();
          i++; // the colon
          value(`${at}.${key}`);
        } else value(`${at}[${n}]`);
        ws();
        if (text[i] === ',') {
          i++;
          ws();
        }
      }
      i++;
    } else if (c === '"') str();
    else while (i < text.length && !',}] \t\n\r'.includes(text[i]!)) i++;
  };
  value('$');
  return out;
}

interface Source {
  file: string;
  section: (typeof SECTIONS)[number];
  locate: (selector: string) => number | undefined;
}

const entryAt = (src: Source, key: string, index: number, raw: unknown): EntryAt => {
  const selector = `${src.section}.${key}[${index}]`;
  return { file: src.file, selector, line: src.locate(selector), raw };
};

// The code-point order Rust's `sort()` gives strings (UTF-8 byte order).
const byCodePoint = (a: string, b: string): number => {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
};

// normalizeIgnoreValueEntries for one raw entry, or null when the engine drops it.
function valueEntry(raw: unknown, at: EntryAt): ValueEntry | null {
  if (!isObject(raw)) return null;
  const rule = normalizeRule(jsStringOrEmpty(raw.rule));
  const value = normalizeValue(jsStringOrEmpty(raw.value));
  if (rule === '' || value === '') return null;
  const files: string[] = [];
  const add = (f: unknown) => {
    if (typeof f === 'string' && f.trim() !== '' && !files.includes(f.trim())) files.push(f.trim());
  };
  add(raw.file);
  if (Array.isArray(raw.files)) raw.files.forEach(add);
  const reason = typeof raw.reason === 'string' && raw.reason.trim() !== '' ? raw.reason.trim() : undefined;
  return { kind: 'ignoreValues', rule, value, files: files.length === 0 ? null : files, ...(reason === undefined ? {} : { reason }), at };
}
const valueKey = (e: ValueEntry) => `${e.rule}\0${e.value}\0${e.files === null ? '' : [...e.files].sort(byCodePoint).join('\u001f')}`;

// normalizeExtensionEntries for one raw entry.
function extensionOf(raw: unknown, at: EntryAt): Extension | null {
  const text = typeof raw === 'string' ? raw : isObject(raw) && typeof raw.ext === 'string' ? raw.ext : null;
  if (text === null) return null;
  let ext = text.trim().toLowerCase();
  if (ext === '') return null;
  if (!ext.startsWith('.')) ext = `.${ext}`;
  return { ext, engine: isObject(raw) && raw.engine === 'text' ? 'text' : 'html', at };
}

// applyDetectionConfigSource for one section.
function apply(config: EffectiveConfig, raw: Record<string, unknown>, src: Source): void {
  const ds = raw.designSystem;
  if (isObject(ds)) {
    const selector = `${src.section}.designSystem.enabled`;
    config.designSystemOff = ds.enabled === false ? { file: src.file, selector, line: src.locate(selector), raw: ds } : null;
  }
  if (Array.isArray(raw.ignoreRules)) {
    raw.ignoreRules.forEach((v, i) => {
      const text = jsString(v);
      if (config.ignoreRules.some((e) => jsString(e.at.raw) === text)) return;
      config.ignoreRules.push({ kind: 'ignoreRules', rule: normalizeRule(text), at: entryAt(src, 'ignoreRules', i, v) });
    });
  }
  if (Array.isArray(raw.ignoreFiles)) {
    raw.ignoreFiles.forEach((v, i) => {
      const glob = jsString(v);
      if (config.ignoreFiles.some((e) => e.glob === glob)) return;
      config.ignoreFiles.push({ kind: 'ignoreFiles', glob, pattern: compileGlob(glob), at: entryAt(src, 'ignoreFiles', i, v) });
    });
  }
  if (Array.isArray(raw.ignoreValues)) {
    raw.ignoreValues.forEach((v, i) => {
      const entry = valueEntry(v, entryAt(src, 'ignoreValues', i, v));
      if (entry === null) return;
      const same = config.ignoreValues.findIndex((e) => valueKey(e) === valueKey(entry));
      if (same === -1) config.ignoreValues.push(entry);
      else config.ignoreValues[same] = entry;
    });
  }
  if (Array.isArray(raw.extensions)) {
    for (const [i, v] of raw.extensions.entries()) {
      const ext = extensionOf(v, entryAt(src, 'extensions', i, v));
      if (ext === null) continue;
      const same = config.extensions.findIndex((e) => e.ext === ext.ext);
      if (same === -1) config.extensions.push(ext);
      else config.extensions[same] = ext;
    }
  }
}

/** readDetectionConfig(root): the config the engine applies, with each entry located. */
export async function readEffectiveConfig(root: string): Promise<EffectiveConfig> {
  const config: EffectiveConfig = { ignoreRules: [], ignoreFiles: [], ignoreValues: [], designSystemOff: null, extensions: [] };
  for (const file of CONFIG_FILES) {
    try {
      if ((await stat(path.join(root, file))).isDirectory()) continue; // the engine's read fails: it skips the file
    } catch (err) {
      if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') continue;
      throw new ImpeccableConfigError(file, err);
    }
    let text: string;
    try {
      text = await readTextSafe(root, file);
    } catch (err) {
      throw new ImpeccableConfigError(file, err); // outside the repo, or not a regular file: the engine would read it
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isObject(parsed)) continue;
    let offsets: Map<string, number> | undefined;
    let starts: number[] | undefined;
    const locate = (selector: string) => {
      offsets ??= jsonOffsets(text);
      starts ??= lineStarts(text);
      const at = offsets.get(`$.${selector}`);
      return at === undefined ? undefined : lineOf(starts, at);
    };
    for (const section of SECTIONS) {
      const raw = parsed[section];
      if (isObject(raw)) apply(config, raw, { file, section, locate });
    }
  }
  return config;
}

// ---- what an entry hides ----

/** A finding as impeccable prints it: the fields the ignores read. */
export interface RawFinding {
  antipattern: string;
  file: string;
  snippet: string;
  ignoreValue?: unknown;
  value?: unknown;
  detail?: unknown;
}

// The engine's glob dialect (config.rs glob_to_regex), matched without a regex. The engine turns a glob into a regex for
// Rust's regex crate, which never backtracks: `**` (and a `/` right after it) is any run of characters but line
// terminators (JS `.`), `*` a run without `/`, `?` one code point but `/`, and `{a,b}` a choice. Its alternatives are
// escaped as the rest of the glob is (only `.+^$()|[]` and the backslash), so a `*` or `?` inside one repeats the
// character before it. Every other character is itself, and the whole path must match. A glob whose regex the crate
// rejects (a `*` or `?` with nothing before it in an alternative, or a `{` inside one, which opens a count that can't
// close) is skipped by the engine: null.
const NOT_SLASH: Atom = (cp) => cp !== 0x2f;
const NOT_LINE_TERMINATOR: Atom = (cp) => cp !== 0x0a && cp !== 0x0d && cp !== 0x2028 && cp !== 0x2029;
const once = (atom: Atom): Term => ({ atom, rep: 'one' });

// One `{…}` alternative as the regex crate parses its escaped text. A `*` or `?` repeats the term before it, already
// repeated or not (the crate takes `a**` and `a?*` as nested repetitions); a `?` right after a repetition makes it lazy,
// which matches the same paths. So a run of them is any number of the character when it holds a `*`, else at most one.
function alternative(part: string): Term[] | null {
  const terms: { atom: Atom; rep: 'one' | 'star' | 'opt' }[] = [];
  for (const c of part) {
    if (c === '{') return null;
    if (c === '*' || c === '?') {
      const last = terms.at(-1);
      if (last === undefined) return null; // nothing to repeat
      if (c === '*') last.rep = 'star';
      else if (last.rep === 'one') last.rep = 'opt';
      continue;
    }
    terms.push({ atom: literal(c), rep: 'one' });
  }
  return terms;
}

/**
 * The longest ignore glob izzy-ds evaluates, in code points. The matcher is linear in the text but also in the pattern,
 * so a huge glob (a hundred thousand `**` segments) costs seconds for every finding it is tried against. A longer one matches
 * nothing here: what it hides can't be attributed, so those findings stay and fail (over-reporting only), and the
 * runner reports the entry itself.
 */
export const GLOB_MAX = 4096;

/** Whether a glob has more than GLOB_MAX code points (counted without building an array of them). */
export function globTooLong(glob: string): boolean {
  if (glob.length <= GLOB_MAX) return false; // never fewer UTF-16 units than code points
  let points = 0;
  for (let i = 0; i < glob.length; i++) {
    const unit = glob.charCodeAt(i);
    // a low surrogate right after a high one completes that code point
    const low = unit >= 0xdc00 && unit <= 0xdfff && i > 0 && glob.charCodeAt(i - 1) >= 0xd800 && glob.charCodeAt(i - 1) <= 0xdbff;
    if (!low && ++points > GLOB_MAX) return true;
  }
  return false;
}

/**
 * globToRegex as a linear-time pattern (linear-glob.ts): `**`, `*`, `?`, `{a,b}`, anchored; null when the engine skips
 * the glob, and when it is longer than GLOB_MAX, which izzy-ds doesn't evaluate.
 */
export function compileGlob(glob: string): LinearPattern | null {
  if (globTooLong(glob)) return null;
  const chars = [...glob];
  const terms: Term[] = [];
  for (let i = 0; i < chars.length; ) {
    const c = chars[i]!;
    if (c === '*') {
      if (chars[i + 1] === '*') {
        terms.push({ atom: NOT_LINE_TERMINATOR, rep: 'star' });
        i += 2;
        if (chars[i] === '/') i++;
      } else {
        terms.push({ atom: NOT_SLASH, rep: 'star' });
        i++;
      }
    } else if (c === '?') {
      terms.push(once(NOT_SLASH));
      i++;
    } else if (c === '{') {
      const end = chars.indexOf('}', i);
      if (end === -1) {
        terms.push(once(literal('{')));
        i++;
      } else {
        const alts = chars.slice(i + 1, end).join('').split(',').map(alternative);
        if (alts.some((a) => a === null)) return null;
        terms.push({ alt: alts as Term[][] });
        i = end + 1;
      }
    } else {
      terms.push(once(literal(c)));
      i++;
    }
  }
  return compileTerms(terms);
}

const toPosix = (p: string) => p.split(path.sep).join('/');
// matchesAnyGlob for one glob: the path, or its last segment.
function globMatches(file: string, glob: LinearPattern): boolean {
  const normalized = toPosix(file);
  return glob.test(normalized) || glob.test(normalized.slice(normalized.lastIndexOf('/') + 1));
}

// shouldIgnoreDetectionFile for one glob; `cwd` is the engine's working directory, the repo root's real path.
function fileIgnored(file: string, cwd: string, glob: LinearPattern): boolean {
  const raw = file.trim();
  if (raw === '') return false;
  if (globMatches(raw, glob)) return true;
  const abs = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
  if (globMatches(abs, glob)) return true;
  const rel = path.relative(cwd, abs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && globMatches(rel, glob);
}

// findingMatchesScopedIgnoreFile: the finding's path, or any of its trailing segment runs, matches a glob.
function scopedMatches(f: RawFinding, globs: readonly string[]): boolean {
  const file = f.file.trim();
  if (file === '') return false;
  const patterns = globs.map(compileGlob).filter((g): g is LinearPattern => g !== null);
  if (patterns.some((g) => globMatches(file, g))) return true;
  const parts = toPosix(file).split('/').filter((p) => p !== '');
  return parts.some((_, i) => patterns.some((g) => globMatches(parts.slice(i).join('/'), g)));
}

/** The rules whose value an ignoreValues entry can name (config.rs DIRECT_VALUE_RULES); others take only `*`. */
export const DIRECT_VALUE_RULES: ReadonlySet<string> = new Set([
  'overused-font', 'bounce-easing', 'design-system-font', 'design-system-color', 'design-system-radius', 'design-system-font-size',
]);

const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function decodeUriComponent(s: string): string {
  const bytes = Buffer.from(s, 'utf8');
  const out: number[] = [];
  for (let i = 0; i < bytes.length; ) {
    if (bytes[i] === 0x25) {
      const hex = i + 2 < bytes.length ? bytes.subarray(i + 1, i + 3).toString('latin1') : '';
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return s;
      out.push(Number.parseInt(hex, 16));
      i += 3;
    } else out.push(bytes[i++]!);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(out));
  } catch {
    return s;
  }
}

function motionValue(text: string): string {
  const bounce = /\banimate-bounce\b/i.exec(text) ?? /cubic-bezier\([^)]+\)/i.exec(text);
  if (bounce !== null) return cleanValue(bounce[0]);
  const animation = /animation(?:-name)?\s*:\s*([^;\n]+)/i.exec(text);
  const token = animation?.[1]!.split(/[,\s]+/).find((part) => /bounce|elastic|wobble|jiggle|spring/i.test(part));
  return token === undefined ? '' : cleanValue(token);
}

/** extractFindingIgnoreValue: the normalised value an ignoreValues entry is matched against ('' when it has none). */
export function findingValue(f: RawFinding): string {
  const rule = normalizeRule(f.antipattern);
  if (!DIRECT_VALUE_RULES.has(rule)) return '';
  const direct = cleanValue(nonEmpty(f.ignoreValue) ?? nonEmpty(f.value) ?? '');
  if (direct !== '') return normalizeValue(direct);
  for (const text of [nonEmpty(f.detail), nonEmpty(f.snippet)]) {
    if (text === undefined) continue;
    if (rule === 'bounce-easing') {
      const motion = motionValue(text);
      if (motion !== '') return normalizeValue(motion);
      continue;
    }
    const m = /primary font:\s*([^()\n;]+)/i.exec(text) ?? /google fonts:\s*([^()\n;]+)/i.exec(text) ?? /font-family\s*:\s*["']?([^'",;\n]+)/i.exec(text);
    if (m !== null) return normalizeValue(m[1]!);
    const param = /[?&]family=([^&:;\n]+)/i.exec(text);
    if (param !== null) return normalizeValue(decodeUriComponent(param[1]!));
  }
  return '';
}

// ---- design-system-color values: the engine compares colours, not their spelling ----

interface Rgba { r: number; g: number; b: number; a: number }

function channel(raw: string, kind: 'rgb' | 'alpha' | 'hue' | 'percent'): number | null {
  const m = /^(-?[0-9]*\.?[0-9]+)(%|deg|rad|turn|grad)?$/.exec(raw.trim());
  if (m === null) return null;
  const unit = m[2] ?? '';
  const n = Number.parseFloat(m[1]!);
  if (!Number.isFinite(n)) return null;
  let value: number;
  let min = Number.NEGATIVE_INFINITY;
  let max = Number.POSITIVE_INFINITY;
  let round = false;
  if (kind === 'rgb') {
    if (unit !== '' && unit !== '%') return null;
    [value, min, max, round] = [unit === '%' ? n * 2.55 : n, 0, 255, true];
  } else if (kind === 'alpha') {
    if (unit !== '' && unit !== '%') return null;
    [value, min, max] = [unit === '%' ? n / 100 : n, 0, 1];
  } else if (kind === 'hue') {
    const turn: Record<string, number> = { '': 1, deg: 1, rad: 180 / Math.PI, turn: 360, grad: 0.9 };
    if (!Object.hasOwn(turn, unit)) return null;
    value = n * turn[unit]!;
  } else {
    if (unit !== '%') return null;
    [value, min, max] = [n / 100, 0, 1];
  }
  if (value < min || value > max) return null;
  return round ? Math.round(value) : value;
}

function colorArgs(body: string): string[] {
  const text = body.trim();
  if (text === '') return [];
  if (text.includes(',')) {
    const parts = text.split(',').map((p) => p.trim()).filter((p) => p !== '');
    const last = parts.at(-1);
    if (last?.includes('/')) return [...parts.slice(0, -1), ...last.split('/').map((p) => p.trim()).filter((p) => p !== '')];
    return parts;
  }
  return text.replace(/\s*\/\s*/g, ' / ').split(/\s+/).filter((p) => p !== '' && p !== '/');
}

const clampByte = (v: number) => Math.min(255, Math.max(0, v));

function hslToRgb(hue: number, s: number, l: number, a: number): Rgba {
  const h = (((hue % 360) + 360) % 360) / 360;
  if (s === 0) {
    const gray = clampByte(Math.round(l * 255));
    return { r: gray, g: gray, b: gray, a };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const toRgb = (t0: number) => {
    let t = t0;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return { r: clampByte(Math.round(toRgb(h + 1 / 3) * 255)), g: clampByte(Math.round(toRgb(h) * 255)), b: clampByte(Math.round(toRgb(h - 1 / 3) * 255)), a };
}

function parseColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase();
  if (text === '') return null;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex !== null) {
    const digits = hex[1]!.length <= 4 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    const bytes = digits.match(/../g)!.map((b) => Number.parseInt(b, 16));
    return { r: bytes[0]!, g: bytes[1]!, b: bytes[2]!, a: (bytes[3] ?? 255) / 255 };
  }
  const fn = /^(rgba?|hsla?)\(([^\n]*)\)$/.exec(text); // the regex crate's `.` stops only at \n
  if (fn === null) return null;
  const parts = colorArgs(fn[2]!);
  if (parts.length < 3 || parts.length > 4) return null;
  const a = parts[3] === undefined ? 1 : channel(parts[3], 'alpha');
  if (a === null) return null;
  if (fn[1]!.startsWith('rgb')) {
    const [r, g, b] = [channel(parts[0]!, 'rgb'), channel(parts[1]!, 'rgb'), channel(parts[2]!, 'rgb')];
    return r === null || g === null || b === null ? null : { r, g, b, a };
  }
  const [h, s, l] = [channel(parts[0]!, 'hue'), channel(parts[1]!, 'percent'), channel(parts[2]!, 'percent')];
  return h === null || s === null || l === null ? null : hslToRgb(h, s, l, a);
}

const colorKey = (value: string): string => {
  const c = parseColor(value);
  return c === null ? '' : `${c.r},${c.g},${c.b},${Math.round(c.a * 255)}`;
};

function valueMatches(rule: string, entry: string, found: string): boolean {
  if (entry === found) return true;
  if (rule !== 'design-system-color') return false;
  const key = colorKey(entry);
  return key !== '' && key === colorKey(found);
}

// isIgnoredFindingValue for one entry.
function valueHides(e: ValueEntry, f: RawFinding): boolean {
  const rule = normalizeRule(f.antipattern);
  if (rule === '' || e.rule !== rule) return false;
  const wildcard = e.value === '*';
  if (!wildcard) {
    const value = findingValue(f);
    if (value === '' || !valueMatches(rule, e.value, value)) return false;
  }
  return e.files !== null ? scopedMatches(f, e.files) : !wildcard;
}

/**
 * The entry that hides a finding of a file impeccable was given, in the engine's order: an ignored file is never scanned,
 * then ignoreRules filters the findings, then ignoreValues. `cwd` is the real path of the repo root (the engine's cwd).
 */
export function hiddenBy(config: EffectiveConfig, f: RawFinding, cwd: string): ConfigEntry | undefined {
  const byFile = config.ignoreFiles.find((e) => e.pattern !== null && fileIgnored(f.file, cwd, e.pattern));
  if (byFile !== undefined) return byFile;
  const rule = normalizeRule(f.antipattern);
  return config.ignoreRules.find((e) => e.rule === rule) ?? config.ignoreValues.find((e) => valueHides(e, f));
}

/** Whether an entry can hide a finding at all (a `*` value needs files; a named value needs a rule that has one). */
export function canHide(e: ConfigEntry): boolean {
  if (e.kind === 'ignoreFiles') return e.pattern !== null;
  if (e.kind === 'ignoreRules') return true;
  return e.value === '*' ? e.files !== null : DIRECT_VALUE_RULES.has(e.rule);
}

// ---- which engine reads a file ----

const HTML_EXTENSIONS = new Set(['.html', '.htm']);

// matchConfiguredExtension: the longest configured extension the file's name ends with (and is longer than).
function configuredExtension(file: string, extensions: readonly Extension[]): Extension | null {
  const name = path.basename(file).toLowerCase();
  let best: Extension | null = null;
  for (const e of extensions) {
    if (name.length > e.ext.length && name.endsWith(e.ext) && (best === null || e.ext.length > best.ext.length)) best = e;
  }
  return best;
}

/** Whether the engine's static HTML engine reads a file (usesHtmlEngine): its configured extension says so, or `.html`/`.htm`. */
export function usesHtmlEngine(file: string, extensions: readonly Extension[]): boolean {
  const configured = configuredExtension(file, extensions);
  return configured === null ? HTML_EXTENSIONS.has(path.extname(file).toLowerCase()) : configured.engine === 'html';
}

/** Whether an extensions entry sends its files to another engine than impeccable's default (which `--no-config` uses). */
export function reroutes(e: Extension): boolean {
  return (e.engine === 'html') !== HTML_EXTENSIONS.has(path.extname(`x${e.ext}`).toLowerCase());
}
