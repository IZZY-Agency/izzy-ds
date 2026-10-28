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

const PLUGIN = /com\.android\.(application|library)/;
const SCAN_DEPTH = 4;

async function gradleFiles(root: string, rel: string, depth: number, out: string[]): Promise<void> {
  const join = (n: string) => (rel === '.' ? n : `${rel}/${n}`);
  for (const e of await entries(path.join(root, rel))) {
    if (e.file && (e.name.endsWith('.gradle') || e.name.endsWith('.gradle.kts') || (e.name === 'libs.versions.toml' && rel.endsWith('gradle')))) {
      out.push(join(e.name));
    } else if (e.dir && depth < SCAN_DEPTH && !SKIP.has(e.name)) await gradleFiles(root, join(e.name), depth + 1, out);
  }
}

export async function detectAndroid(root: string): Promise<boolean> {
  const gradleRoot = await findGradleRoot(root);
  if (gradleRoot === null) return false;
  const files: string[] = [];
  await gradleFiles(root, gradleRoot, 0, files);
  for (const f of files) {
    try {
      if (PLUGIN.test(await readTextSafe(root, f))) return true;
    } catch {
      // unreadable file: not evidence
    }
  }
  return false;
}
