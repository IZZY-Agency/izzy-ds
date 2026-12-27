// What a check says of a gap of its walk (issue #121): the walker (src/core/glob.ts) answers what it could not look at,
// and this module holds the one place where a gap becomes a unit and its words, so another answer is a change here.
// A check never passes what it could not look at: each gap is an `error` unit, `<prefix>:unread:<path>`.
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { gapProblem, type RepoGap } from '../core/glob.js';
import { isRepoPath } from '../core/safe-fs.js';
import type { CheckScope, InstallGap } from '../core/seams.js';
import type { CheckUnitResult, Platform, Stage } from '../core/types.js';
import { shellWord } from '../lifecycle/shell.js';
import { withHint } from './hints.js';

/**
 * What a person does about a gap. The chmod command only where a mode is what refused (EACCES, not on Windows; EPERM is
 * the system's own refusal, which no mode lifts).
 */
export function gapRemedy(gap: RepoGap, platform: NodeJS.Platform = process.platform): string {
  if (gap.why === 'name') return 'rename it';
  const operand = shellWord(gap.path.startsWith('-') ? `./${gap.path}` : gap.path); // `-private` alone would read as an option
  return `make the folder readable${gap.code === 'EACCES' && platform !== 'win32' ? ` (run chmod u+rx ${operand} from the repository root)` : ''}`;
}

/** What a refusal adds when a search found nothing, or too much, and could not look everywhere; '' without a gap. */
export const lookedElsewhere = (gaps: readonly RepoGap[]): string =>
  gaps.length === 0 ? '' : `, and izzy-ds could not look everywhere (${gaps.map((g) => `${gapProblem(g)}: ${gapRemedy(g)}`).join('; ')})`;

/**
 * One line for one place, whatever could not be looked for there: `other can't be listed (EACCES), so <so>, and <so>; make
 * the folder readable (…); if <there> is there, <then>; then plan again, and <tells>`: how to make it readable once, and each
 * other thing to do. `notes` are of the same gap, one or more.
 */
export function gapNote(notes: readonly InstallGap[]): string {
  const { gap } = notes[0]!;
  const remedy = gapRemedy(gap);
  const only = notes.length === 1 ? notes[0]! : null;
  const ways = notes.flatMap((n) => (n.if === undefined ? [] : [n.if]));
  const tells = [...new Set(notes.flatMap((n) => (n.tells === undefined ? [] : [`, and ${n.tells}`])))].join('');
  const again = `then ${only?.again ?? 'plan again'}${tells}`;
  const hint =
    only?.if !== undefined ? `if ${only.if.there} is there, ${remedy} and ${only.if.then}`
    : only?.tells !== undefined ? `${remedy}${tells}`
    : ways.length > 0 ? [remedy, ...ways.map((w) => `if ${w.there} is there, ${w.then}`), again].join('; ')
    : `${remedy}, ${again}`;
  return withHint(`${gapProblem(gap)}, so ${notes.map((n) => n.so).join(', and ')}`, hint);
}

/** `src/a can't be listed (EACCES), so what it holds was not checked; make the folder readable (run … from the repository root) or narrow <globs>, then check again`. */
export function gapMessage(gap: RepoGap, globs?: string, platform: NodeJS.Platform = process.platform): string {
  const what =
    gap.why === 'unreadable' ? ', so what it holds was not checked'
    : gap.kind === 'folder' ? ", so izzy-ds can't check what it holds"
    : ", so izzy-ds can't check it";
  const narrow = gap.why === 'unreadable' && globs !== undefined ? ` or narrow ${globs}` : '';
  return withHint(`${gapProblem(gap)}${what}`, `${gapRemedy(gap, platform)}${narrow}, then check again`);
}

/** A gap as an entry of an adoption scan's `unsupported` (ScanSection): a scan judges nothing, so it only says it. */
export function scanGapText(gap: RepoGap): string {
  if (gap.why === 'unreadable') {
    return `${gap.path === '.' ? "the project's root folder" : `${gap.path}: a folder that`} can't be read; what it holds is not scanned`;
  }
  const what = /[\u0000-\u001f\u007f\\]/.test(gap.path) ? 'holds a control character or a backslash' : 'starts like a Windows drive';
  return `${JSON.stringify(gap.path)}: its name ${what}, so izzy-ds can't pass it to a tool; not scanned`;
}

/** Where a gap's unit goes, and `globs`: the config keys whose globs reached it, for the message. */
export interface GapPlace {
  prefix: string;
  scope: Platform | 'core';
  stage: Stage;
  globs?: string;
}

/**
 * The id of a gap's unit. One rule for every path, whatever the gap is, so two paths never share an id: one that no
 * repo path can hold, or that holds a `"` itself, is quoted, as in the message; any other is written as it is.
 */
export const gapUnitId = (prefix: string, { path }: RepoGap): string =>
  `${prefix}:unread:${path === '.' || (isRepoPath(path) && !path.includes('"')) ? path : JSON.stringify(path)}`;

/** One `error` unit per gap. */
export const gapUnits = (gaps: readonly RepoGap[], { prefix, scope, stage, globs }: GapPlace): CheckUnitResult[] =>
  gaps.map((g) => ({
    unit: gapUnitId(prefix, g), scope, stage, outcome: 'error', findings: [], detail: gapMessage(g, globs),
  }));

/**
 * The gaps of a native platform's source stage, whose files come from two walks, `source` and `translations`: one unit
 * per folder or name in the stage. Where both walks met it, it is the source walk's, and names both config keys.
 */
export function unreadUnits(platform: 'ios' | 'android', source: readonly RepoGap[], copy: readonly RepoGap[]): CheckUnitResult[] {
  const met = (gaps: readonly RepoGap[]) => (g: RepoGap) => gaps.some((o) => o.path === g.path);
  const place = { scope: platform, stage: 'source' } as const;
  const [ownKey, copyKey] = [`platforms.${platform}.source`, `platforms.${platform}.translations`];
  return [
    ...source.flatMap((g) => gapUnits([g], { ...place, prefix: `${platform}:source`, globs: met(copy)(g) ? `${ownKey} and ${copyKey}` : ownKey })),
    ...gapUnits(copy.filter((g) => !met(source)(g)), { ...place, prefix: `${platform}:source:copy`, globs: copyKey }),
  ];
}

const nfc = (p: string) => p.normalize('NFC');

/**
 * Whether the file system shows that `named`, another spelling of the gap's (or a link's) path, is another entry than it: both
 * are there and differ, or one is there and the other is not. macOS finds a name by either Unicode form; most Linux ones
 * keep the two apart, as two entries. Any other answer (a failed lookup, or neither there any more) shows nothing.
 */
export function isAnother(root: string, gap: Pick<RepoGap, 'path'>, named: string): boolean {
  const look = (rel: string): string => {
    try {
      const { dev, ino } = lstatSync(path.join(root, ...rel.split('/')), { bigint: true });
      return `${dev}:${ino}`;
    } catch (err) {
      return ['ENOENT', 'ENOTDIR'].includes(String((err as NodeJS.ErrnoException).code)) ? 'absent' : 'unknown';
    }
  };
  const [own, other] = [look(gap.path), look(named)];
  return own !== other && own !== 'unknown' && other !== 'unknown';
}

/**
 * Those of `paths`, each as a walk lists it, that a file of `files` names: as it is written, or in another Unicode form unless
 * that is shown to be another entry (isAnother).
 */
export function pathsNamed(root: string, paths: readonly string[], files: readonly string[]): string[] {
  const forms = new Map<string, string[]>();
  for (const f of files) forms.set(nfc(f), [...(forms.get(nfc(f)) ?? []), f]);
  return paths.filter((p) => (forms.get(nfc(p)) ?? []).some((f) => f === p || !isAnother(root, { path: p }, f)));
}

/**
 * The gaps a scoped run answers for: those a file of the scope lies in (or is), of the files `takes` says the walk takes
 * (takesFile). `rejected` are the run's changed paths the scope can't hold (AdapterContext.rejected), judged the same way.
 * The whole scope answers for every gap.
 * A path is compared as it is written, then in NFC: a file system may list a name in another Unicode form than git gives
 * it. The other form counts unless it is shown to be another entry (isAnother), and `takes` is then asked for both spellings
 * of the way to the file, as the globs may hold either.
 */
export function gapsInScope(root: string, gaps: readonly RepoGap[], scope: CheckScope, takes: (file: string) => boolean, rejected: readonly string[] = []): RepoGap[] {
  if (scope.all) return [...gaps];
  const files = [...scope.files, ...rejected];
  return gaps.filter((g) => {
    if (g.path === '.') return files.some(takes);
    const depth = g.path.split('/').length;
    const form = nfc(g.path);
    const another = new Map<string, boolean>(); // the file system's answer for each other spelling, asked once
    return files.some((f) => {
      const segs = f.split('/');
      const named = segs.slice(0, depth).join('/');
      if (named === g.path) return takes(f);
      if (nfc(named) !== form || !(takes(f) || takes([g.path, ...segs.slice(depth)].join('/')))) return false;
      if (!another.has(named)) another.set(named, isAnother(root, g, named));
      return !another.get(named);
    });
  });
}
