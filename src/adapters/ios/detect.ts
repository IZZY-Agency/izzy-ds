// Whether a repo is an iOS project the SwiftUI adapter serves (Plan 5 Tasks 1 and 11): `.izzy-ds/config.json` configures
// `platforms.ios` (as the web adapter's detect does), or an iOS project's folder holds a SwiftUI App. An iOS project is
// an Xcode project that builds for iOS or a SwiftPM manifest that declares `.iOS(`. Projects under the kit's own folder,
// dependency managers' and build output folders, and the kit's own generated token package
// (`tokens-dist/ios/<brand>/DSTokens/Package.swift`), are not the repo's own.
//
// Every file is read as tokens, so a comment or a string is never a declaration (review I04, I25):
// - project.pbxproj: `SDKROOT = iphoneos|iphonesimulator` in any build settings, or `SDKROOT = auto` (Xcode 27's
//   Multiplatform template) with iphoneos or iphonesimulator among `SUPPORTED_PLATFORMS` (sdk.ts, the rule the install
//   steps share); quoting and spacing don't matter.
// - Package.swift: `.iOS(` in code, outside comments and string literals.
// - A Swift file under the project's folder (the folder holding the .xcodeproj or Package.swift, with the same skips):
//   `@main` on a struct, class, enum or actor that conforms to `App` or `SwiftUI.App`, in a file that doesn't import
//   Capacitor. So a UIKit app's, React Native's or Flutter's AppDelegate never counts, nor Capacitor's SwiftUI shell
//   around its web view (Task 11 ruling): `init` sets up iOS only for a SwiftUI app, and `--platforms ios` never
//   depends on detection.
// Limits (review codex-1): the entry is not tied to an application target (R07, declined): detection stays a cheap
// guess whose worst result is a refusal naming the command to go on with, and the installer does the exact analysis.
// Conditional-compilation directives are skipped, not evaluated (R09): `@main` under `#if os(iOS)` before a shared
// declaration counts, and so does an entry or a Capacitor import under `#if os(macOS)`. Regex literals are not read.
// The walks are breadth-first and stop at the first SwiftUI App, or answer false once the Swift file budget is spent. A project file is read up to MAX_BYTES from its start:
// a large project.pbxproj is never skipped, its head is read (the bound was raised from 8 MiB, and the head of a larger
// file still holds its build settings or a cut that the token scan ignores). Swift files are bounded by DETECT_LIMITS:
// at most maxSwiftFiles in one detection (shallow files first, where an app's entry lives), each read up to
// maxSwiftBytes, and only one that holds `@main` is tokenized.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Detection } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { gapsOnce, listingGap, type RepoGap } from '../../core/glob.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { detectionReadGap, projectFileGap } from '../project-files.js';
import { readTextHeadSafe } from '../../core/safe-fs.js';
import { isIosSdk } from './sdk.js';

const SKIP = new Set(['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'Carthage', '.git']);
const MAX_BYTES = 64 * 1024 * 1024;
// The kit's generated package, at the root or under a consumer's registry root (tokens/meta.ts tokensPackageDir).
const GENERATED_MANIFEST = new RegExp(`(^|/)${OUTPUT_DIR}/ios/[^/]+/DSTokens/Package\\.swift$`);

export interface DetectLimits {
  maxSwiftFiles: number; // Swift files read in one detection, over every project folder
  maxSwiftBytes: number; // the head of each Swift file that is read
}
export const DETECT_LIMITS: Readonly<DetectLimits> = Object.freeze({ maxSwiftFiles: 10_000, maxSwiftBytes: 1024 * 1024 });

export async function detectIos(root: string, limits: DetectLimits = DETECT_LIMITS): Promise<Detection> {
  try {
    if ((await loadConfig(root)).platforms.ios !== undefined) return { found: true, gaps: [] };
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a project
  }
  const gaps: RepoGap[] = [];
  const found = await holdsSwiftUiProject(root, limits, gaps);
  return { found, gaps: gapsOnce(gaps) };
}

async function holdsSwiftUiProject(root: string, limits: DetectLimits, gaps: RepoGap[]): Promise<boolean> {
  const budget = { files: limits.maxSwiftFiles };
  const searched: string[] = []; // project folders whose Swift files were read: a folder inside one is not read again
  let level = [''];
  while (level.length > 0) {
    const next: string[] = [];
    for (const dir of level) {
      for (const e of await list(root, dir, gaps)) {
        const rel = dir === '' ? e.name : `${dir}/${e.name}`;
        let ios = false;
        if (e.isFile() && e.name === 'Package.swift' && !GENERATED_MANIFEST.test(rel)) {
          ios = manifestIsIos(await read(root, rel, gaps));
        } else if (e.isDirectory() && e.name.endsWith('.xcodeproj')) {
          ios = pbxprojIsIos(await read(root, `${rel}/project.pbxproj`, gaps)); // a folder read by name, never listed
        } else if (e.isDirectory() && !SKIP.has(e.name)) {
          next.push(rel);
        }
        if (ios && !searched.some((s) => s === '' || dir === s || dir.startsWith(`${s}/`))) {
          searched.push(dir);
          if (await holdsSwiftUiApp(root, dir, limits, budget, gaps)) return true;
          if (budget.files <= 0) return false; // the search ran out: no later project is walked (review R13)
        }
      }
    }
    level = next;
  }
  return false;
}

/** Whether a Swift file under `dir` declares a SwiftUI App (breadth first; SKIP folders are not entered). */
async function holdsSwiftUiApp(root: string, dir: string, limits: DetectLimits, budget: { files: number }, gaps: RepoGap[]): Promise<boolean> {
  if (budget.files <= 0) return false;
  let level = [dir];
  while (level.length > 0) {
    const next: string[] = [];
    for (const d of level) {
      for (const e of await list(root, d, gaps)) {
        const rel = d === '' ? e.name : `${d}/${e.name}`;
        if (e.isFile() && e.name.endsWith('.swift')) {
          budget.files -= 1;
          const text = await read(root, rel, gaps, limits.maxSwiftBytes, detectionReadGap);
          if (text.includes('@main') && declaresSwiftUiApp(text)) return true;
          if (budget.files <= 0) return false; // before the next folder: one it could not look into anyway is no gap (#288 review 1)
        } else if (e.isDirectory() && !SKIP.has(e.name)) {
          next.push(rel);
        }
      }
    }
    level = next;
  }
  return false;
}

// The entries of a folder, sorted; none when it is gone. One that can't be listed has none either, and is put in `gaps`
// (issue #253). Its own listing, not walkRepo's: the search is breadth first and stops at the first SwiftUI App or at its
// file budget, where the walk reads the whole tree before it answers.
async function list(root: string, dir: string, gaps: RepoGap[]): Promise<Dirent[]> {
  try {
    const entries = await readdir(dir === '' ? root : path.join(root, ...dir.split('/')), { withFileTypes: true });
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); // symlinks are neither file nor folder
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    const gap = await listingGap(root, dir === '' ? '.' : dir, err);
    if (gap === null) throw err;
    gaps.push(gap);
    return [];
  }
}

/**
 * The head of a file; '' when it can't be read, and what keeps it from being read goes to `gaps`: a folder, or the project
 * file itself. Read as one of the Swift sources (`gapOf` detectionReadGap) the file is never a gap, whatever its name.
 */
async function read(root: string, rel: string, gaps: RepoGap[], maxBytes: number = MAX_BYTES, gapOf: typeof detectionReadGap = projectFileGap): Promise<string> {
  try {
    return await readTextHeadSafe(root, rel, maxBytes);
  } catch (err) {
    const gap = await gapOf(root, rel, err);
    if (gap !== null) gaps.push(gap);
    return '';
  }
}

// `first`: the token is the first on its line (a conditional-compilation directive runs to the end of its line).
type Token = { kind: 'word' | 'string' | 'punct'; text: string; first: boolean };

const RAW_OPEN = /#+"/y;

/** The index after a block comment that opens at `i`; Swift's nest. */
function commentEnd(text: string, i: number, nested: boolean): number {
  let depth = 1;
  i += 2;
  while (i < text.length && depth > 0) {
    if (text.startsWith('*/', i)) { depth -= 1; i += 2; } else if (nested && text.startsWith('/*', i)) { depth += 1; i += 2; } else i += 1;
  }
  return i;
}

/**
 * The content's bounds and the index after a Swift string literal that opens at `i` (review R08): raw strings with their
 * `#` count (`#"…"#`, `##"""…"""##`), whose escapes and interpolations take the same count (`\#(…)`), and interpolations
 * whose expressions hold strings, parentheses and comments of their own. A single-line string ends at its line's end.
 */
function swiftStringEnd(text: string, i: number): { from: number; to: number; end: number } {
  let hashes = 0;
  while (text[i] === '#') { hashes += 1; i += 1; }
  const quote = text.startsWith('"""', i) ? '"""' : '"';
  const close = quote + '#'.repeat(hashes);
  const escape = `\\${'#'.repeat(hashes)}`;
  const from = i + quote.length;
  let j = from;
  while (j < text.length) {
    if (text.startsWith(close, j)) return { from, to: j, end: j + close.length };
    if (quote === '"' && text[j] === '\n') return { from, to: j, end: j };
    if (text.startsWith(escape, j)) {
      j += escape.length;
      j = text[j] === '(' ? interpolationEnd(text, j) : j + 1;
    } else j += 1;
  }
  return { from, to: j, end: j };
}

/** The index after the interpolation's parenthesised expression that opens at `i`. */
function interpolationEnd(text: string, i: number): number {
  let depth = 0;
  while (i < text.length) {
    const c = text[i]!;
    RAW_OPEN.lastIndex = i;
    if (c === '"' || (c === '#' && RAW_OPEN.test(text))) i = swiftStringEnd(text, i).end;
    else if (c === '/' && text[i + 1] === '*') i = commentEnd(text, i, true);
    else {
      if (c === '(') depth += 1;
      else if (c === ')' && --depth === 0) return i + 1;
      i += 1;
    }
  }
  return i;
}

/**
 * Tokens of an old-style plist or of Swift source, without comments. A plist's strings keep their content (escapes
 * left as they are) and its words hold `.`, `-` and `/`. In Swift (`swift`): block comments nest, strings are read as
 * swiftStringEnd says, a word is an identifier (Unicode letters too, a backticked one without its backticks) or a
 * dotted path of them, and `#` before a quote opens a raw string. An unterminated comment or string ends the scan.
 */
function tokenize(text: string, swift: boolean): Token[] {
  const tokens: Token[] = [];
  const wordChar = swift ? (ch: string): boolean => /[A-Za-z0-9_$.]/.test(ch) || ch > '\u007f' : (ch: string): boolean => /[A-Za-z0-9_$.\-/]/.test(ch);
  let first = true;
  let i = 0;
  const push = (kind: Token['kind'], t: string): void => { tokens.push({ kind, text: t, first }); first = false; };
  while (i < text.length) {
    const c = text[i]!;
    RAW_OPEN.lastIndex = i;
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = commentEnd(text, i, swift);
      if (text.slice(i, end).includes('\n')) first = true;
      i = end;
    } else if (swift && (c === '"' || (c === '#' && RAW_OPEN.test(text)))) {
      const s = swiftStringEnd(text, i);
      push('string', text.slice(s.from, s.to));
      i = s.end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      push('string', text.slice(i + 1, j));
      i = j + 1;
    } else if (/\s/.test(c)) {
      if (c === '\n') first = true;
      i += 1;
    } else if (swift && c === '`') {
      const end = text.indexOf('`', i + 1);
      const stop = end === -1 || text.slice(i + 1, end).includes('\n') ? i + 1 : end + 1;
      if (stop === i + 1) push('punct', c);
      else push('word', text.slice(i + 1, end));
      i = stop;
    } else if (wordChar(c)) {
      let j = i + 1;
      while (j < text.length && wordChar(text[j]!) && !(text[j] === '/' && (text[j + 1] === '/' || text[j + 1] === '*'))) j += 1;
      push('word', text.slice(i, j));
      i = j;
    } else {
      push('punct', c);
      i += 1;
    }
  }
  return tokens;
}

/** Every value assigned to `key` (`key = value;`, quoted or not; a list's items joined by spaces). */
function settings(tokens: Token[], key: string): string[] {
  const values: string[] = [];
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (tokens[i]!.kind === 'punct' || tokens[i]!.text !== key || tokens[i + 1]!.text !== '=' || tokens[i + 1]!.kind !== 'punct') continue;
    const parts: string[] = [];
    for (let j = i + 2; j < tokens.length && !(tokens[j]!.kind === 'punct' && tokens[j]!.text === ';'); j++) {
      if (tokens[j]!.kind !== 'punct') parts.push(tokens[j]!.text);
    }
    values.push(parts.join(' '));
  }
  return values;
}

export function pbxprojIsIos(text: string): boolean {
  const tokens = tokenize(text, false);
  const supported = settings(tokens, 'SUPPORTED_PLATFORMS').join(' ');
  return settings(tokens, 'SDKROOT').some((sdk) => isIosSdk(sdk, supported));
}

export function manifestIsIos(text: string): boolean {
  const tokens = tokenize(text, true);
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === 'word' && t.text.endsWith('.iOS') && tokens[i + 1]!.text === '(' && tokens[i + 1]!.kind === 'punct') return true;
  }
  return false;
}

const MODIFIERS = new Set(['public', 'internal', 'fileprivate', 'private', 'package', 'final', 'open', 'nonisolated']);
const TYPE_KINDS = new Set(['struct', 'class', 'enum', 'actor']);
const isPunct = (t: Token | undefined, text: string): boolean => t !== undefined && t.kind === 'punct' && t.text === text;

/** The index after the balanced group that opens at `i` (`(`…`)` or `<`…`>`), or `i` when none opens there. */
function skipGroup(tokens: Token[], i: number, open: string, close: string): number {
  if (!isPunct(tokens[i], open)) return i;
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    if (isPunct(tokens[j], open)) depth += 1;
    else if (isPunct(tokens[j], close) && --depth === 0) return j + 1;
  }
  return tokens.length;
}

const isWord = (t: Token | undefined, text?: string): boolean => t !== undefined && t.kind === 'word' && (text === undefined || t.text === text);
const DIRECTIVES = new Set(['if', 'elseif', 'else', 'endif']);
const IMPORT_KINDS = new Set(['typealias', 'struct', 'class', 'enum', 'protocol', 'let', 'var', 'func']);
const APP = new Set(['App', 'SwiftUI.App']);
// The app delegates of current templates (review R12): Xcode's UIKit app and React Native's (UIResponder,
// UIApplicationDelegate), Flutter's (FlutterAppDelegate), Expo's (ExpoAppDelegate); sources in
// test/fixtures/ios/detect/README.md.
const APP_DELEGATES = new Set(['UIResponder', 'UIApplicationDelegate', 'FlutterAppDelegate', 'ExpoAppDelegate',
  'UIKit.UIResponder', 'UIKit.UIApplicationDelegate', 'Flutter.FlutterAppDelegate', 'Expo.ExpoAppDelegate']);

/**
 * The index after the conditional-compilation directive lines (`#if …`, `#elseif …`, `#else`, `#endif`) from `j`
 * (review R09). They are skipped, not evaluated: an entry under `#if os(macOS)` counts as any other.
 */
function skipDirectives(tokens: Token[], j: number): number {
  while (isPunct(tokens[j], '#') && tokens[j]!.first && isWord(tokens[j + 1]) && DIRECTIVES.has(tokens[j + 1]!.text)) {
    j += 2;
    while (j < tokens.length && !tokens[j]!.first) j += 1;
  }
  return j;
}

/**
 * The complete top-level names of an inheritance clause, from the token after its `:` to its body or `where`
 * (review R11): `Delegate<App>` names `Delegate`; an attribute (`@preconcurrency`) or `~` before a name is dropped;
 * `A & B` names both.
 */
function clauseNames(tokens: Token[], j: number): string[] {
  const names: string[] = [];
  let entry: string[] = [];
  let other = false;
  const end = (): void => { if (entry.length === 1 && !other) names.push(entry[0]!); entry = []; other = false; };
  while (j < tokens.length) {
    j = skipDirectives(tokens, j);
    const t = tokens[j];
    if (t === undefined || isPunct(t, '{') || isWord(t, 'where')) break;
    if (isPunct(t, ',') || isPunct(t, '&')) { end(); j += 1; } else if (isPunct(t, '<')) j = skipGroup(tokens, j, '<', '>');
    else if (isPunct(t, '(')) j = skipGroup(tokens, j, '(', ')');
    else if (isPunct(t, '@') && isWord(tokens[j + 1])) j = skipGroup(tokens, j + 2, '(', ')');
    else if (isPunct(t, '~')) j += 1;
    else { if (t.kind === 'word') entry.push(t.text); else other = true; j += 1; }
  }
  end();
  return names;
}

/** The type `@main` at `i` declares, with its kind and its own clause's names; null when no type declaration follows. */
function mainDeclaration(tokens: Token[], i: number): { kind: string; name: string; names: string[] } | null {
  let j = i + 2;
  for (;;) { // further attributes, modifiers and directive lines before the declaration
    const t = tokens[j];
    const k = skipDirectives(tokens, j);
    if (k !== j) j = k;
    else if (isPunct(t, '@') && isWord(tokens[j + 1])) j = skipGroup(tokens, j + 2, '(', ')');
    else if (t?.kind === 'word' && MODIFIERS.has(t.text)) j += 1;
    else break;
  }
  if (!isWord(tokens[j]) || !TYPE_KINDS.has(tokens[j]!.text) || !isWord(tokens[j + 1])) return null;
  const kind = tokens[j]!.text;
  const name = tokens[j + 1]!.text;
  j = skipGroup(tokens, j + 2, '<', '>');
  return { kind, name, names: isPunct(tokens[j], ':') ? clauseNames(tokens, j + 1) : [] };
}

/** The `@main` declarations of Swift source. */
function mains(tokens: Token[]): { kind: string; name: string; names: string[] }[] {
  const out: { kind: string; name: string; names: string[] }[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (!isPunct(tokens[i], '@') || !isWord(tokens[i + 1], 'main')) continue;
    const d = mainDeclaration(tokens, i);
    if (d !== null) out.push(d);
  }
  return out;
}

/** Whether an extension of `name` in the same source names `App` in its clause (review R10). */
function extensionGivesApp(tokens: Token[], name: string): boolean {
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (!isWord(tokens[i], 'extension') || !isWord(tokens[i + 1], name)) continue;
    const j = skipGroup(tokens, i + 2, '<', '>');
    if (isPunct(tokens[j], ':') && clauseNames(tokens, j + 1).some((n) => APP.has(n))) return true;
  }
  return false;
}

/** Whether the source imports Capacitor, whole or scoped (`import class Capacitor.CAPBridgeViewController`, review R11). */
function importsCapacitor(tokens: Token[]): boolean {
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (!isWord(tokens[i], 'import')) continue;
    const at = isWord(tokens[i + 1]) && IMPORT_KINDS.has(tokens[i + 1]!.text) && isWord(tokens[i + 2]) ? i + 2 : i + 1;
    if (isWord(tokens[at]) && tokens[at]!.text.split('.')[0] === 'Capacitor') return true;
  }
  return false;
}

/**
 * Positive evidence that Swift source's entry is no SwiftUI App: its `@main` type is a class whose own clause names a
 * recognised app delegate (APP_DELEGATES), and no extension in the source gives that class `App`. Anything else,
 * including an unknown class and no `@main` it can read, is false: the installer asks the checker instead (Task 11
 * coordinator ruling: an explicit --platforms ios never rests on detection's rule; review R12).
 */
export function mainIsNonAppClass(text: string): boolean {
  const tokens = tokenize(text, true);
  const d = mains(tokens)[0];
  if (d === undefined || d.kind !== 'class' || d.names.some((n) => APP.has(n))) return false;
  return d.names.some((n) => APP_DELEGATES.has(n)) && !extensionGivesApp(tokens, d.name);
}

/**
 * Whether Swift source declares `@main` on a type that conforms to `App` (or `SwiftUI.App`) in its own clause or in an
 * extension in the same source, and doesn't import Capacitor (Capacitor's iOS template is a SwiftUI App around its web
 * view: not a SwiftUI app to check). An import under `#if` counts as any other.
 */
export function declaresSwiftUiApp(text: string): boolean {
  const tokens = tokenize(text, true);
  if (importsCapacitor(tokens)) return false;
  return mains(tokens).some((d) => d.names.some((n) => APP.has(n)) || extensionGivesApp(tokens, d.name));
}

