// Test helper: every file under root as text, keyed by repo-relative POSIX path.
import { readFile, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';

export async function readTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(rel);
      else if (entry.isFile()) out[rel] = await readFile(path.join(root, rel), 'utf8');
    }
  }
  await walk('');
  return out;
}

/**
 * readTree, plus every folder as `<rel>/` (value '<folder>'), so an empty folder left behind shows (round 6): folders
 * under `.izzy-ds/` (izzy-ds's own state: staging, locks) are left out; the files there are listed as readTree lists them.
 */
export async function readTreeAndFolders(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!rel.startsWith('.izzy-ds/')) out[`${rel}/`] = '<folder>';
        await walk(rel);
      } else if (entry.isFile()) out[rel] = await readFile(path.join(root, rel), 'utf8');
    }
  }
  await walk('');
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export interface TreeEntry {
  kind: 'file' | 'folder' | 'link';
  /** A file's text, a link's target as written; '' for a folder. */
  value: string;
}
/**
 * Every file, folder and link under root by its repo-relative POSIX path (issue #232), so a link removed or led elsewhere
 * shows, and no name can hide another entry. Folders under `.izzy-ds/` are left out, as in readTreeAndFolders.
 */
export async function readTreeFoldersAndLinks(root: string): Promise<Record<string, TreeEntry>> {
  const out: [string, TreeEntry][] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!rel.startsWith('.izzy-ds/')) out.push([rel, { kind: 'folder', value: '' }]);
        await walk(rel);
      } else if (entry.isSymbolicLink()) out.push([rel, { kind: 'link', value: await readlink(path.join(root, rel)) }]);
      else if (entry.isFile()) out.push([rel, { kind: 'file', value: await readFile(path.join(root, rel), 'utf8') }]);
    }
  }
  await walk('');
  return Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
