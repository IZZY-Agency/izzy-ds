// What a source stage says of a symbolic link (issue #252). The walk (src/core/glob.ts) never follows one, so what it leads
// to is not checked there: each link the source globs match, or could match below, is an `error` unit that names it,
// `<platform>:source:link:<path>`, also when the same run checks the file at its real place: izzy-ds never has to work out
// where a link leads.
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isConfigGlob } from '../core/config.js';
import { literalGlobPrefix, repoPaths } from '../core/glob.js';
import type { CheckScope } from '../core/seams.js';
import type { CheckUnitResult, Platform } from '../core/types.js';
import { gapsInScope } from './gaps.js';
import { withHint } from './hints.js';

/** A link of a source walk. One named like a file (`src/theme.css`) that leads to a folder, or to nothing, is both. */
export interface SourceLink {
  path: string;
  file: boolean; // the globs match the link's own path (RepoWalk.links)
  folder: boolean; // they could match below it (LinkedRepoWalk.linkedFolders)
}

/** The links of a walk that asked for its linked folders, sorted by path. */
export const sourceLinks = (links: readonly string[], linkedFolders: readonly string[]): SourceLink[] =>
  [...new Set([...links, ...linkedFolders])].sort().map((p) => ({ path: p, file: links.includes(p), folder: linkedFolders.includes(p) }));

/** Which of `files` are symbolic links now; one that is gone, or that can't be looked at, is none. */
export const linksOf = (root: string, files: readonly string[]): string[] =>
  files.filter((f) => {
    try {
      return lstatSync(path.join(root, ...f.split('/'))).isSymbolicLink();
    } catch {
      return false;
    }
  });

/** The first folder on the way to `file` that is a symbolic link now, or undefined: what lies below it no walk reads. */
export const linkAbove = (root: string, file: string): string | undefined => {
  const folders = file.split('/').slice(0, -1);
  return folders.map((_, i) => folders.slice(0, i + 1).join('/')).find((d) => linksOf(root, [d]).length > 0);
};

/**
 * Which of `files` are not there: the file system says that there is no such entry (ENOENT), or that a folder of the path is
 * none (ENOTDIR). Any other failure to look says nothing of it, and a link is there wherever it leads.
 */
export const goneOf = (root: string, files: readonly string[]): string[] =>
  files.filter((f) => {
    try {
      lstatSync(path.join(root, ...f.split('/')));
      return false;
    } catch (err) {
      return ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');
    }
  });

/**
 * The links a scoped run answers for: one that is itself a file of the scope, or that such a file lies below, judged as
 * the gap of a folder is (gapsInScope): the other Unicode form of its name counts unless it is shown to be another entry.
 * The whole scope answers for every link.
 */
export function linksInScope(root: string, links: readonly SourceLink[], scope: CheckScope, takes: (file: string) => boolean, rejected: readonly string[] = []): SourceLink[] {
  if (scope.all) return [...links];
  const named = new Set(repoPaths(root).named(links.map((l) => l.path), scope.files));
  const below = new Set(gapsInScope(root, links.map((l) => ({ path: l.path, kind: 'folder', why: 'unreadable' })), scope, takes, rejected).map((g) => g.path));
  return links.filter((l) => named.has(l.path) || below.has(l.path));
}

// What is not checked and what to do, in words that hold wherever the link leads, as izzy-ds does not look: outside the
// repository, to nothing, or to a file the same run checks at its real place.
// The link has to leave the globs. `generated` is the config's one key that takes a path out of `source`, and nothing takes
// one out of `translations`. A path a glob would read as a pattern (`[slug]`), or that the config takes no glob for, can't be
// written there as it is, so the way out is a narrower glob.
// A link that is both a file and a folder to the globs needs both entries: each alone leaves the other's error.
function linkMessage({ path: at, file, folder }: SourceLink, platform: Platform, source: boolean, copy: boolean): string {
  const [ownKey, copyKey] = [`platforms.${platform}.source`, `platforms.${platform}.translations`];
  const keys = [...(source ? [ownKey] : []), ...(copy ? [copyKey] : [])];
  const entries = [...(file ? [at] : []), ...(folder ? [`${at}/**`] : [])];
  const leaveOut = source && literalGlobPrefix(at) === at && entries.every(isConfigGlob)
    ? `add ${entries.join(' and ')} to platforms.${platform}.generated${copy ? `, and narrow ${copyKey}` : ''}`
    : `narrow ${keys.join(' and ')}`;
  return withHint(
    `${at} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link`,
    `leave the link out (${leaveOut}), and if what it leads to belongs to the project, keep that in the repository under a glob of ${keys.join(' or ')}, then check again`,
  );
}

/**
 * One `error` unit per link of a platform's source stage, sorted by path. `copy` are those of a native platform's second
 * walk, `translations`: the id is the link's whichever walk met it, and the detail names the config keys that reach it.
 */
export function linkUnits(platform: Platform, source: readonly SourceLink[], copy: readonly SourceLink[] = []): CheckUnitResult[] {
  const at = (links: readonly SourceLink[]) => new Map(links.map((l) => [l.path, l]));
  const [own, second] = [at(source), at(copy)];
  // a walk's own globs decide what the link is to it: a file to one may be a folder to the other
  const merged = (p: string): SourceLink => {
    const both = [own.get(p), second.get(p)];
    return { path: p, file: both.some((l) => l?.file), folder: both.some((l) => l?.folder) };
  };
  return [...new Set([...own.keys(), ...second.keys()])].sort().map((p) => ({
    unit: `${platform}:source:link:${p}`, scope: platform, stage: 'source', outcome: 'error', findings: [],
    detail: linkMessage(merged(p), platform, own.has(p), second.has(p)),
  }));
}
