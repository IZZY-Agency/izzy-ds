// What a source stage says of a symbolic link (issue #252). The walk (src/core/glob.ts) never follows one, so what it leads
// to is not checked there: each link the source globs match, or could match below, is an `error` unit that names it,
// `<platform>:source:link:<path>`, also when the same run checks the file at its real place: izzy-ds never has to work out
// where a link leads. The iOS stage words its own (src/adapters/ios/source/run-source.ts).
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { literalGlobPrefix } from '../core/glob.js';
import type { CheckScope } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { gapsInScope } from './gaps.js';
import { withHint } from './hints.js';

/** A link of a source walk; `folder`: the globs could match below it, not the link itself (RepoWalk.linkedFolders). */
export interface SourceLink {
  path: string;
  folder: boolean;
}

/** The links of a walk that asked for its linked folders, sorted by path. */
export const sourceLinks = (links: readonly string[], linkedFolders: readonly string[]): SourceLink[] =>
  [...links.map((p) => ({ path: p, folder: false })), ...linkedFolders.map((p) => ({ path: p, folder: true }))]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** Which of `files` are symbolic links now; one that is gone, or that can't be looked at, is none. */
export const linksOf = (root: string, files: readonly string[]): string[] =>
  files.filter((f) => {
    try {
      return lstatSync(path.join(root, ...f.split('/'))).isSymbolicLink();
    } catch {
      return false;
    }
  });

/**
 * The links a scoped run answers for: one that is itself a file of the scope, or that such a file lies below, judged as
 * the gap of a folder is (gapsInScope). The whole scope answers for every link.
 */
export function linksInScope(root: string, links: readonly SourceLink[], scope: CheckScope, takes: (file: string) => boolean, rejected: readonly string[] = []): SourceLink[] {
  if (scope.all) return [...links];
  const named = new Set(scope.files.map((f) => f.normalize('NFC')));
  const below = new Set(gapsInScope(root, links.map((l) => ({ path: l.path, kind: 'folder', why: 'unreadable' })), scope, takes, rejected).map((g) => g.path));
  return links.filter((l) => named.has(l.path.normalize('NFC')) || below.has(l.path));
}

// What to do: the check has to reach the file at its real place, and the link has to leave the globs. `generated` is the
// config's one key that takes a path out of `source`, and nothing takes one out of `translations`. A path a glob would read
// as a pattern (`[slug]`) can't be written there as it is, so the way out is a narrower glob.
function linkMessage({ path: at, folder }: SourceLink, platform: 'web' | 'android', source: boolean, copy: boolean): string {
  const [ownKey, copyKey] = [`platforms.${platform}.source`, `platforms.${platform}.translations`];
  const keys = [...(source ? [ownKey] : []), ...(copy ? [copyKey] : [])].join(' and ');
  const leaveOut = source && literalGlobPrefix(at) === at
    ? `add ${at}${folder ? '/**' : ''} to platforms.${platform}.generated${copy ? `, and narrow ${copyKey}` : ''}`
    : `narrow ${keys}`;
  const [what, files, them] = folder ? ['what is below it', 'files at their', 'them'] : ['it', 'file at its', 'it'];
  return withHint(
    `${at} is a symbolic link: izzy-ds does not follow links, so ${what} is not checked`,
    `check the ${files} real place (a glob of ${keys} must match ${them}) and leave the link out (${leaveOut}), then check again`,
  );
}

/**
 * One `error` unit per link of a platform's source stage. `copy` are those of Android's second walk, `translations`: a link
 * both walks met is the source walk's, and names both config keys (as unreadUnits does for a gap).
 */
export function linkUnits(platform: 'web' | 'android', source: readonly SourceLink[], copy: readonly SourceLink[] = []): CheckUnitResult[] {
  const met = (links: readonly SourceLink[], link: SourceLink) => links.some((l) => l.path === link.path);
  const unit = (id: string, detail: string): CheckUnitResult => ({ unit: id, scope: platform, stage: 'source', outcome: 'error', findings: [], detail });
  return [
    ...source.map((l) => unit(`${platform}:source:link:${l.path}`, linkMessage(l, platform, true, met(copy, l)))),
    ...copy.filter((l) => !met(source, l)).map((l) => unit(`${platform}:source:copy:link:${l.path}`, linkMessage(l, platform, false, true))),
  ];
}
