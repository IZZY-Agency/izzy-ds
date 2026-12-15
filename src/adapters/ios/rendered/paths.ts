// Folder checks for the rendered stage's own paths below the repository root (review D03, D10): each existing segment
// must be a real folder, never a link, so nothing the stage deletes, writes or reads is redirected elsewhere.
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

/** The first segment of `rel` (repo-relative) that is a link or not a folder; null when every existing one is a real folder. */
export async function linkedSegment(root: string, rel: string): Promise<string | null> {
  let cur = '';
  for (const part of rel.split('/')) {
    cur = cur === '' ? part : `${cur}/${part}`;
    let st;
    try {
      st = await lstat(path.join(root, cur));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; // the rest is made later, through safe-fs
      throw err;
    }
    if (st.isSymbolicLink()) return `${cur} is a link`;
    if (!st.isDirectory()) return `${cur} is not a folder`;
  }
  return null;
}

/** A file of a checked folder: a regular file, not a link (null when it is missing). */
export async function regularFile(root: string, rel: string): Promise<'file' | 'missing' | string> {
  try {
    const st = await lstat(path.join(root, rel));
    if (st.isSymbolicLink()) return `${rel} is a link`;
    return st.isFile() ? 'file' : `${rel} is not a regular file`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw err;
  }
}

const MANAGED = '.izzy-ds';
const inManaged = (rel: string) => rel.toLowerCase() === MANAGED || rel.toLowerCase().startsWith(`${MANAGED}/`);

/**
 * Why the snapshot root can't be used (review D11); null when its real path is inside the real repository root and
 * outside `.izzy-ds/`, which izzy-ds manages and clears. A root that does not exist yet is judged by the real path of
 * its nearest existing folder, since recording makes it.
 */
export async function snapshotRootProblem(root: string, rel: string): Promise<string | null> {
  const where = `the snapshot folder ${rel} (platforms.ios.options.snapshots)`;
  if (inManaged(rel)) return `${where} is inside ${MANAGED}/, which izzy-ds manages and clears: keep the references elsewhere in the repository`;
  const realRoot = await realpath(root);
  const rest: string[] = [];
  let cur = rel;
  for (;;) {
    let real: string;
    try {
      real = cur === '' ? realRoot : await realpath(path.join(root, cur));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      rest.unshift(path.posix.basename(cur));
      const up = path.posix.dirname(cur);
      cur = up === '.' ? '' : up;
      continue;
    }
    const full = path.join(real, ...rest);
    if (!full.startsWith(`${realRoot}/`)) return `${where} is ${full} once links are followed, outside the repository`;
    const inside = path.relative(realRoot, full).split(path.sep).join('/');
    if (inManaged(inside)) return `${where} is ${inside} once links are followed, inside ${MANAGED}/, which izzy-ds manages and clears`;
    return null;
  }
}

/**
 * Why a planned recording destination can't be written (review 2 F11); null when each one that exists is a real folder
 * whose real path is inside the resolved snapshot root. `folders` are the component folders, relative to `snapshotsRel`;
 * the runner writes the references there, so a link (wherever it points) is refused. Missing ones are made by recording.
 */
export async function recordFolderProblem(root: string, snapshotsRel: string, folders: string[]): Promise<string | null> {
  let realSnapshots: string | null = null;
  for (const folder of [...new Set(folders)].sort()) {
    const rel = `${snapshotsRel}/${folder}`;
    let st;
    try {
      st = await lstat(path.join(root, rel));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    if (st.isSymbolicLink()) return `${rel} is a link: recording writes the references there, so it must be a real folder`;
    if (!st.isDirectory()) return `${rel} is not a folder: recording writes the references there`;
    realSnapshots ??= await realpath(path.join(root, snapshotsRel));
    const real = await realpath(path.join(root, rel));
    if (!real.startsWith(`${realSnapshots}/`)) return `${rel} is ${real} once links are followed, outside the snapshot folder ${snapshotsRel}`;
  }
  return null;
}

// A character that can continue a path: a match that touches one is part of a longer path, not the image's own.
const PATH_CHAR = /[A-Za-z0-9._%,~+@/-]/;

/** `text` with each occurrence of the exact path `from`, standing alone at path boundaries, replaced by `to` (review D16). */
export function replacePath(text: string, from: string, to: string): string {
  let out = '';
  let at = 0;
  for (let i = text.indexOf(from); i !== -1; i = text.indexOf(from, i + 1)) {
    const before = i === 0 ? '' : text[i - 1]!;
    const after = text[i + from.length] ?? '';
    // a sentence's full stop after the path is not part of it, unless more path follows
    const afterIsPath = after !== '' && PATH_CHAR.test(after) && !(after === '.' && !PATH_CHAR.test(text[i + from.length + 1] ?? ''));
    if (i < at || (before !== '' && PATH_CHAR.test(before)) || afterIsPath) continue;
    out += text.slice(at, i) + to;
    at = i + from.length;
  }
  return out + text.slice(at);
}
