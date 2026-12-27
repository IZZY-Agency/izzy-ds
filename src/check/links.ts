// What a source stage says of a symbolic link (issue #252). The walk (src/core/glob.ts) never follows one, so what it leads
// to is not checked there: each link the source globs match, or could match below, is an `error` unit that names it,
// `<platform>:source:link:<path>`, also when the same run checks the file at its real place: izzy-ds never has to work out
// where a link leads. The iOS stage words its own (src/adapters/ios/source/run-source.ts).
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isConfigGlob } from '../core/config.js';
import { couldReach, leadsToFolder, literalGlobPrefix, neverEntered, takesFile } from '../core/glob.js';
import type { CheckScope } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { gapsInScope, isAnother } from './gaps.js';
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

/** The changed paths of a scope that are links now, each with whether it leads to a folder (or to what can't be told). */
export const changedLinks = async (root: string, files: readonly string[]): Promise<Map<string, boolean>> =>
  new Map(await Promise.all(linksOf(root, files).map(async (f) => [f, await leadsToFolder(root, f)] as const)));

/** Whether a walk of `globs` less `exclude` would answer the link `rel`: matched as a file, or as a folder they could match below. */
export const namesLink = (rel: string, folder: boolean, globs: readonly string[], exclude: readonly string[]): boolean =>
  !neverEntered(rel) && (takesFile(rel, globs, exclude) || (folder && couldReach(rel, globs, exclude)));

/** True when a folder on the way to `rel`, or `rel` itself, is a symbolic link: a reader that opens it would follow that. */
export const throughLink = (root: string, rel: string): boolean => {
  const segs = rel.split('/');
  return linksOf(root, segs.map((_, i) => segs.slice(0, i + 1).join('/'))).length > 0;
};

/**
 * The links a scoped run answers for: one that is itself a file of the scope, or that such a file lies below, judged as
 * the gap of a folder is (gapsInScope): the other Unicode form of its name counts unless it is shown to be another entry.
 * The whole scope answers for every link.
 */
export function linksInScope(root: string, links: readonly SourceLink[], scope: CheckScope, takes: (file: string) => boolean, rejected: readonly string[] = []): SourceLink[] {
  if (scope.all) return [...links];
  const nfc = (p: string) => p.normalize('NFC');
  const named = (l: SourceLink) => scope.files.some((f) => f === l.path || (nfc(f) === nfc(l.path) && !isAnother(root, l, f)));
  const below = new Set(gapsInScope(root, links.map((l) => ({ path: l.path, kind: 'folder', why: 'unreadable' })), scope, takes, rejected).map((g) => g.path));
  return links.filter((l) => named(l) || below.has(l.path));
}

// What to do, in words that hold wherever the link leads, as izzy-ds does not look: outside the repository, or to nothing.
// The link has to leave the globs. `generated` is the config's one key that takes a path out of `source`, and nothing takes
// one out of `translations`. A path a glob would read as a pattern (`[slug]`), or that the config takes no glob for, can't be
// written there as it is, so the way out is a narrower glob.
// A link that is both a file and a folder to the globs needs both entries: each alone leaves the other's error.
function linkMessage({ path: at, file, folder }: SourceLink, platform: 'web' | 'android', source: boolean, copy: boolean): string {
  const [ownKey, copyKey] = [`platforms.${platform}.source`, `platforms.${platform}.translations`];
  const keys = [...(source ? [ownKey] : []), ...(copy ? [copyKey] : [])];
  const entries = [...(file ? [at] : []), ...(folder ? [`${at}/**`] : [])];
  const leaveOut = source && literalGlobPrefix(at) === at && entries.every(isConfigGlob)
    ? `add ${entries.join(' and ')} to platforms.${platform}.generated${copy ? `, and narrow ${copyKey}` : ''}`
    : `narrow ${keys.join(' and ')}`;
  const what = !folder ? 'it' : file ? 'what it leads to' : 'what is below it';
  return withHint(
    `${at} is a symbolic link: izzy-ds does not follow links, so ${what} is not checked`,
    `leave the link out (${leaveOut}), and if what it leads to belongs to the project, keep that in the repository under a glob of ${keys.join(' or ')}, then check again`,
  );
}

/**
 * One `error` unit per link of a platform's source stage, sorted by path. `copy` are those of Android's second walk,
 * `translations`: the id is the link's whichever walk met it, and the detail names the config keys that reach it.
 */
export function linkUnits(platform: 'web' | 'android', source: readonly SourceLink[], copy: readonly SourceLink[] = []): CheckUnitResult[] {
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
