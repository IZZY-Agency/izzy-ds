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
// The walks are breadth-first and stop at the first SwiftUI App. A project file is read up to MAX_BYTES from its start:
// a large project.pbxproj is never skipped, its head is read (the bound was raised from 8 MiB, and the head of a larger
// file still holds its build settings or a cut that the token scan ignores). Swift files are bounded by DETECT_LIMITS:
// at most maxSwiftFiles in one detection (shallow files first, where an app's entry lives), each read up to
// maxSwiftBytes, and only one that holds `@main` is tokenized.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { OUTPUT_DIR } from '../../core/layout.js';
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

export async function detectIos(root: string, limits: DetectLimits = DETECT_LIMITS): Promise<boolean> {
  try {
    if ((await loadConfig(root)).platforms.ios !== undefined) return true;
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a project
  }
  const budget = { files: limits.maxSwiftFiles };
  const searched: string[] = []; // project folders whose Swift files were read: a folder inside one is not read again
  let level = [''];
  while (level.length > 0) {
    const next: string[] = [];
    for (const dir of level) {
      for (const e of await list(root, dir)) {
        const rel = dir === '' ? e.name : `${dir}/${e.name}`;
        let ios = false;
        if (e.isFile() && e.name === 'Package.swift' && !GENERATED_MANIFEST.test(rel)) {
          ios = manifestIsIos(await read(root, rel));
        } else if (e.isDirectory() && e.name.endsWith('.xcodeproj')) {
          ios = pbxprojIsIos(await read(root, `${rel}/project.pbxproj`));
        } else if (e.isDirectory() && !SKIP.has(e.name)) {
          next.push(rel);
        }
        if (ios && !searched.some((s) => s === '' || dir === s || dir.startsWith(`${s}/`))) {
          searched.push(dir);
          if (await holdsSwiftUiApp(root, dir, limits, budget)) return true;
        }
      }
    }
    level = next;
  }
  return false;
}

/** Whether a Swift file under `dir` declares a SwiftUI App (breadth first; SKIP folders are not entered). */
async function holdsSwiftUiApp(root: string, dir: string, limits: DetectLimits, budget: { files: number }): Promise<boolean> {
  let level = [dir];
  while (level.length > 0) {
    const next: string[] = [];
    for (const d of level) {
      for (const e of await list(root, d)) {
        const rel = d === '' ? e.name : `${d}/${e.name}`;
        if (e.isFile() && e.name.endsWith('.swift')) {
          if (budget.files <= 0) return false;
          budget.files -= 1;
          const text = await readTextHeadSafe(root, rel, limits.maxSwiftBytes).catch(() => '');
          if (text.includes('@main') && declaresSwiftUiApp(text)) return true;
        } else if (e.isDirectory() && !SKIP.has(e.name)) {
          next.push(rel);
        }
      }
    }
    level = next;
  }
  return false;
}

async function list(root: string, dir: string): Promise<Dirent[]> {
  try {
    const entries = await readdir(dir === '' ? root : path.join(root, ...dir.split('/')), { withFileTypes: true });
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); // symlinks are neither file nor folder
  } catch {
    return []; // unreadable or gone
  }
}

const read = (root: string, rel: string): Promise<string> => readTextHeadSafe(root, rel, MAX_BYTES).catch(() => '');

type Token = { kind: 'word' | 'string' | 'punct'; text: string };

/**
 * Tokens of an old-style plist or of Swift source, without comments. Strings keep their content (escapes left as they
 * are); Swift's block comments nest. An unterminated comment or string ends the scan.
 */
function tokenize(text: string, nestedComments: boolean): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end + 1;
    } else if (c === '/' && text[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text.startsWith('*/', i)) { depth -= 1; i += 2; } else if (nestedComments && text.startsWith('/*', i)) { depth += 1; i += 2; } else i += 1;
      }
    } else if (c === '"') {
      const triple = text.startsWith('"""', i);
      const close = triple ? '"""' : '"';
      let j = i + close.length;
      while (j < text.length && !text.startsWith(close, j)) j += text[j] === '\\' ? 2 : 1;
      tokens.push({ kind: 'string', text: text.slice(i + close.length, j) });
      i = j + close.length;
    } else if (/\s/.test(c)) {
      i += 1;
    } else if (/[A-Za-z0-9_$.\-/]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_$.\-/]/.test(text[j]!) && !(text[j] === '/' && (text[j + 1] === '/' || text[j + 1] === '*'))) j += 1;
      tokens.push({ kind: 'word', text: text.slice(i, j) });
      i = j;
    } else {
      tokens.push({ kind: 'punct', text: c });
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

/**
 * Whether Swift source declares `@main` on a type that conforms to `App` (or `SwiftUI.App`) in its declaration, and
 * doesn't import Capacitor (Capacitor's iOS template is a SwiftUI App around its web view: not a SwiftUI app to check).
 */
/** Whether a type's inheritance clause, from the token after its `:`, names `App` (or `SwiftUI.App`) before its body. */
function clauseNamesApp(tokens: Token[], j: number): boolean {
  for (; j < tokens.length && !isPunct(tokens[j], '{') && !(tokens[j]!.kind === 'word' && tokens[j]!.text === 'where'); j++) {
    if (tokens[j]!.kind === 'word' && (tokens[j]!.text === 'App' || tokens[j]!.text === 'SwiftUI.App')) return true;
  }
  return false;
}

/**
 * Positive evidence that Swift source's entry is no SwiftUI App: its `@main` type is a class whose own clause doesn't
 * name `App`, and no extension in the source gives that class `App` (an app delegate: UIKit, React Native, Flutter).
 * Anything else, including no `@main` it can read, is false: setup asks the checker instead (Task 11 coordinator ruling:
 * an explicit --platforms ios never rests on detection's rule).
 */
export function mainIsNonAppClass(text: string): boolean {
  const tokens = tokenize(text, true);
  let name: string | null = null;
  for (let i = 0; i + 1 < tokens.length && name === null; i++) {
    if (!isPunct(tokens[i], '@') || tokens[i + 1]!.kind !== 'word' || tokens[i + 1]!.text !== 'main') continue;
    let j = i + 2;
    for (;;) { // further attributes and modifiers before the declaration
      const t = tokens[j];
      if (isPunct(t, '@') && tokens[j + 1]?.kind === 'word') j = skipGroup(tokens, j + 2, '(', ')');
      else if (t?.kind === 'word' && MODIFIERS.has(t.text)) j += 1;
      else break;
    }
    if (tokens[j]?.kind !== 'word' || tokens[j]!.text !== 'class' || tokens[j + 1]?.kind !== 'word') return false;
    const declared = tokens[j + 1]!.text;
    j = skipGroup(tokens, j + 2, '<', '>');
    if (isPunct(tokens[j], ':') && clauseNamesApp(tokens, j + 1)) return false;
    name = declared;
  }
  if (name === null) return false;
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (tokens[i]!.kind !== 'word' || tokens[i]!.text !== 'extension' || tokens[i + 1]!.kind !== 'word' || tokens[i + 1]!.text !== name) continue;
    const j = skipGroup(tokens, i + 2, '<', '>');
    if (isPunct(tokens[j], ':') && clauseNamesApp(tokens, j + 1)) return false;
  }
  return true;
}

export function declaresSwiftUiApp(text: string): boolean {
  const tokens = tokenize(text, true);
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i]!.kind === 'word' && tokens[i]!.text === 'import' && tokens[i + 1]!.kind === 'word' && tokens[i + 1]!.text === 'Capacitor') return false;
  }
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (!isPunct(tokens[i], '@') || tokens[i + 1]!.kind !== 'word' || tokens[i + 1]!.text !== 'main') continue;
    let j = i + 2;
    for (;;) { // further attributes and modifiers before the declaration
      const t = tokens[j];
      if (isPunct(t, '@') && tokens[j + 1]?.kind === 'word') j = skipGroup(tokens, j + 2, '(', ')');
      else if (t?.kind === 'word' && MODIFIERS.has(t.text)) j += 1;
      else break;
    }
    if (tokens[j]?.kind !== 'word' || !TYPE_KINDS.has(tokens[j]!.text) || tokens[j + 1]?.kind !== 'word') continue;
    j = skipGroup(tokens, j + 2, '<', '>');
    if (isPunct(tokens[j], ':') && clauseNamesApp(tokens, j + 1)) return true;
  }
  return false;
}

