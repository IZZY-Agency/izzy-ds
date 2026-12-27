// What a check says of a gap of its walk (issue #121): the walker (src/core/glob.ts) answers what it could not look at,
// and this module holds the one place where a gap becomes a unit and its words, so another answer is a change here.
// A check never passes what it could not look at: each gap is an `error` unit, `<prefix>:unread:<path>`.
import { gapFault, gapName, gapProblem, sameEntry, type RepoGap } from '../core/glob.js';
import { isRepoPath } from '../core/safe-fs.js';
import type { CheckScope, InstallGap } from '../core/seams.js';
import type { CheckUnitResult, Platform, Stage } from '../core/types.js';
import { shellWord } from '../lifecycle/shell.js';
import { withHint } from './hints.js';

/** How many places one message, or the command in it, names; the rest it counts (review 1 of #329, finding 8). */
const MAX_NAMED = 20;

/**
 * Gaps that one text can say, together: those whose fault and remedy read the same, and for which `rest`, what else a text
 * says of each, is the same too. In the order each group is first met.
 */
export function alikeGaps<T>(items: readonly T[], gapOf: (item: T) => RepoGap, rest: (item: T) => unknown = () => null): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const gap = gapOf(item);
    const key = JSON.stringify([gapFault(gap), gap.kind, gap.owner, rest(item)]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

// `src/a can't be listed (EACCES)`; of several alike, `each of a, b and c can't be …`, or `each of a, …, t and 280 more can't be …`.
// `most`: how many are named.
function alikeProblem(gaps: readonly RepoGap[], most = MAX_NAMED): string {
  if (gaps.length === 1) return gapProblem(gaps[0]!);
  const named = gaps.slice(0, most).map(gapName);
  const last = gaps.length > most ? `${gaps.length - most} more` : named.pop()!;
  return `each of ${named.join(', ')} and ${last} ${gapFault(gaps[0]!)}`;
}

/**
 * What a person does about a gap, or about several alike (alikeGaps). The chmod command only where it helps: a mode is what
 * refused (EACCES, not on Windows; EPERM is the system's own refusal, which no mode lifts), a look at the file or
 * folder showed that this user owns it and so can change it, and it is no link, whose mode says nothing of what it leads to.
 */
export function gapRemedy(gap: RepoGap | readonly RepoGap[], platform: NodeJS.Platform = process.platform): string {
  const gaps = Array.isArray(gap) ? (gap as readonly RepoGap[]) : [gap as RepoGap];
  const { why, kind, code, link, owner } = gaps[0]!;
  const one = gaps.length === 1;
  if (why === 'name') return one ? 'rename it' : 'rename each';
  if (link) return `make what ${one ? 'it' : 'each'} leads to readable`;
  if (owner === 'other') return `ask ${one ? 'its' : 'their'} owner or an administrator for read access`;
  if (owner === 'unknown') return `make ${one ? `the ${kind}` : 'each'} readable`;
  // `-private` alone would read as an option
  const operands = gaps.slice(0, MAX_NAMED).map((g) => shellWord(g.path.startsWith('-') ? `./${g.path}` : g.path)).join(' ');
  const others = gaps.length > MAX_NAMED ? `, and the same for the other ${gaps.length - MAX_NAMED}` : '';
  const chmod = code === 'EACCES' && platform !== 'win32' ? ` (run chmod ${kind === 'file' ? 'u+r' : 'u+rx'} ${operands} from the repository root${others})` : '';
  return `make ${one ? `the ${kind}` : 'each'} readable${chmod}`;
}

/** Where a search could not look for a project, after "look for a web project": in a folder, or in a project file (issue #307), or in `several` of them. */
export const gapPlace = (gap: RepoGap, several = false): string => (gap.kind !== 'file' ? 'there' : several ? 'in them' : 'in it');

/** What a refusal adds when a search found nothing, or too much, and could not look everywhere; '' without a gap. */
export const lookedElsewhere = (gaps: readonly RepoGap[]): string =>
  gaps.length === 0 ? '' : `, and izzy-ds could not look everywhere (${alikeGaps(gaps, (g) => g).map((alike) => `${alikeProblem(alike)}: ${gapRemedy(alike)}`).join('; ')})`;

/**
 * One line for one place, whatever could not be looked for there: `other can't be listed (EACCES), so <so>, and <so>; make
 * the folder readable (…); if <there> is there, <then>; then plan again, and <tells>`: how to make it readable once, and each
 * other thing to do. `notes` are of the same gap, one or more; `gaps`, the gaps they are said of, where several are alike
 * and the notes hold for each (alikeGaps); `most`, how many of those are named: the rest are counted.
 */
export function gapNote(notes: readonly InstallGap[], gaps: readonly RepoGap[] = [notes[0]!.gap], most?: number): string {
  const remedy = gapRemedy(gaps);
  const only = notes.length === 1 ? notes[0]! : null;
  const ways = notes.flatMap((n) => (n.if === undefined ? [] : [n.if]));
  const tells = [...new Set(notes.flatMap((n) => (n.tells === undefined ? [] : [`, and ${n.tells}`])))].join('');
  const again = `then ${only?.again ?? 'plan again'}${tells}`;
  const hint =
    only?.if !== undefined ? `if ${only.if.there} is there, ${remedy} and ${only.if.then}`
    : only?.tells !== undefined ? `${remedy}${tells}`
    : ways.length > 0 ? [remedy, ...ways.map((w) => `if ${w.there} is there, ${w.then}`), again].join('; ')
    : `${remedy}, ${again}`;
  return withHint(`${alikeProblem(gaps, most)}, so ${notes.map((n) => (gaps.length > 1 ? n.soOfSeveral ?? n.so : n.so)).join(', and ')}`, hint);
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
 * The gaps a scoped run answers for: those a file of the scope lies in (or is), of the files `takes` says the walk takes
 * (takesFile). `rejected` are the run's changed paths the scope can't hold (AdapterContext.rejected), judged the same way.
 * The whole scope answers for every gap.
 * A path is compared as it is written, then in NFC: a file system may list a name in another Unicode form than git gives
 * it. The other form counts unless the file system shows it to be another entry (sameEntry), and `takes` is then asked for both spellings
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
      if (nfc(named) !== form) return false;
      // a changed path that is a gap's folder itself is a link (issue #292): git lists no real folder
      const isLink = g.kind === 'folder' && segs.length === depth;
      if (named === g.path) return isLink || takes(f);
      if (!(isLink || takes(f) || takes([g.path, ...segs.slice(depth)].join('/')))) return false;
      if (!another.has(named)) another.set(named, sameEntry(root, g.path, named) === 'two');
      return !another.get(named);
    });
  });
}
