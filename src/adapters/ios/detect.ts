// Whether a repo is an iOS project (Plan 5 Task 1): `.izzy-ds/config.json` configures `platforms.ios` (as the web
// adapter's detect does), or an Xcode project builds for iOS, or a SwiftPM manifest declares `.iOS(`. Projects under
// the kit's own folder, dependency managers' and build output folders, and the kit's own generated token package
// (`tokens-dist/ios/<brand>/DSTokens/Package.swift`), are not the repo's own.
//
// Both kinds of file are read as tokens, so a comment or a string is never a declaration (review I04, I25):
// - project.pbxproj: `SDKROOT = iphoneos|iphonesimulator` in any build settings, or `SDKROOT = auto` (Xcode 27's
//   Multiplatform template) with iphoneos among `SUPPORTED_PLATFORMS`; quoting and spacing don't matter.
// - Package.swift: `.iOS(` in code, outside comments and string literals.
// The walk is breadth-first and stops at the first project that is iOS. A file is read up to MAX_BYTES from its start:
// a large project.pbxproj is never skipped, its head is read (the bound was raised from 8 MiB, and the head of a larger
// file still holds its build settings or a cut that the token scan ignores).
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { readTextHeadSafe } from '../../core/safe-fs.js';

const SKIP = new Set(['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'Carthage', '.git']);
const MAX_BYTES = 64 * 1024 * 1024;
const IOS_SDKS = new Set(['iphoneos', 'iphonesimulator']);
// The kit's generated package, at the root or under a consumer's registry root (tokens/meta.ts tokensPackageDir).
const GENERATED_MANIFEST = new RegExp(`(^|/)${OUTPUT_DIR}/ios/[^/]+/DSTokens/Package\\.swift$`);

export async function detectIos(root: string): Promise<boolean> {
  try {
    if ((await loadConfig(root)).platforms.ios !== undefined) return true;
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look for a project
  }
  let level = [''];
  while (level.length > 0) {
    const next: string[] = [];
    for (const dir of level) {
      for (const e of await list(root, dir)) {
        const rel = dir === '' ? e.name : `${dir}/${e.name}`;
        if (e.isFile() && e.name === 'Package.swift' && !GENERATED_MANIFEST.test(rel)) {
          if (manifestIsIos(await read(root, rel))) return true;
        } else if (e.isDirectory() && e.name.endsWith('.xcodeproj')) {
          const pbx = `${rel}/project.pbxproj`;
          if (pbxprojIsIos(await read(root, pbx))) return true;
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
  const sdks = settings(tokens, 'SDKROOT').map((v) => v.trim());
  if (sdks.some((s) => IOS_SDKS.has(s))) return true;
  return sdks.includes('auto') && settings(tokens, 'SUPPORTED_PLATFORMS').some((v) => v.split(/\s+/).includes('iphoneos'));
}

export function manifestIsIos(text: string): boolean {
  const tokens = tokenize(text, true);
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === 'word' && t.text.endsWith('.iOS') && tokens[i + 1]!.text === '(' && tokens[i + 1]!.kind === 'punct') return true;
  }
  return false;
}
