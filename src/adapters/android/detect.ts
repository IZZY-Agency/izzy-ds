// Android project detection (Plan 6 Task 1). Read-only.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readTextSafe } from '../../core/safe-fs.js';

const SKIP = new Set(['node_modules', '.git', '.izzy-ds', 'build']);
const SETTINGS = new Set(['settings.gradle', 'settings.gradle.kts']);
const MAX_DEPTH = 2;

async function entries(dir: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const list = await readdir(dir, { withFileTypes: true });
    return list
      .map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}

/** The repo-relative POSIX directory ('.' for the root) holding settings.gradle(.kts), nearest first, depth <= 2. */
export async function findGradleRoot(root: string): Promise<string | null> {
  let level: string[] = ['.'];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const rel of level) {
      const list = await entries(path.join(root, rel));
      if (list.some((e) => e.file && SETTINGS.has(e.name))) return rel;
      for (const e of list) if (e.dir && !SKIP.has(e.name)) next.push(rel === '.' ? e.name : `${rel}/${e.name}`);
    }
    level = next;
  }
  return null;
}

// Comments blanked (same length): `//` and `/* */` in Gradle scripts (Kotlin and Groovy), `#` in TOML. A quoted string
// is read whole, so a `//` or `#` inside one is no comment, and its content is blanked too unless it is exactly an
// Android plugin id (`com.android.application`, optionally `:<version>`): text quoted in a string declares nothing.
const PLUGIN_ID = /^com\.android\.(?:application|library)(?::[^"'\s]*)?$/;
export function maskComments(src: string, toml: boolean): string {
  const out = src.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const close = triple ? c.repeat(3) : c;
      let j = i + close.length;
      while (j < src.length && !src.startsWith(close, j) && (triple || src[j] !== '\n')) j += src[j] === '\\' && !triple ? 2 : 1;
      if (!PLUGIN_ID.test(src.slice(i + close.length, j))) blank(i + close.length, Math.min(j, src.length));
      i = Math.min(src.length, j + close.length);
    } else if (toml && c === '#') {
      const end = src.indexOf('\n', i);
      blank(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
    } else if (!toml && src.startsWith('//', i)) {
      const end = src.indexOf('\n', i);
      blank(i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end;
    } else if (!toml && src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
    } else i++;
  }
  return out.join('');
}

const ANDROID_ID = String.raw`["']com\.android\.(?:application|library)`;
// An applied plugin: `id("…")`, `id '…'`, `apply plugin: '…'`, `apply(plugin = "…")`.
const GRADLE_DECL = new RegExp(String.raw`(?:\bid\s*\(?\s*|\bapply\s*\(?\s*plugin\s*[:=]\s*)${ANDROID_ID}["']`);
// A version-catalog plugin entry: `id = "…"`, or the `"<id>:<version>"` shorthand.
const CATALOG_ID = new RegExp(String.raw`(?:\bid\s*=\s*${ANDROID_ID}["']|=\s*${ANDROID_ID}:)`);

// Every Gradle script and version catalog under the Gradle root, at any depth (the depth limit is findGradleRoot's).
async function gradleFiles(root: string, rel: string, out: string[]): Promise<void> {
  const join = (n: string) => (rel === '.' ? n : `${rel}/${n}`);
  for (const e of await entries(path.join(root, rel))) {
    if (e.file && (e.name.endsWith('.gradle') || e.name.endsWith('.gradle.kts') || e.name.endsWith('.versions.toml'))) {
      out.push(join(e.name));
    } else if (e.dir && !SKIP.has(e.name)) await gradleFiles(root, join(e.name), out);
  }
}

/** An Android project: an active com.android.application/library plugin declaration or catalog id under the Gradle root. */
export async function detectAndroid(root: string): Promise<boolean> {
  const gradleRoot = await findGradleRoot(root);
  if (gradleRoot === null) return false;
  const files: string[] = [];
  await gradleFiles(root, gradleRoot, files);
  for (const f of files) {
    let text: string;
    try {
      text = await readTextSafe(root, f);
    } catch {
      continue; // unreadable file: not evidence
    }
    const toml = f.endsWith('.toml');
    if ((toml ? CATALOG_ID : GRADLE_DECL).test(maskComments(text, toml))) return true;
  }
  return false;
}
