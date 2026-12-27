import { FILE_HEADERS_ONLY, formatPatch, structuredPatch, type StructuredPatch, type StructuredPatchHunk } from 'diff';
import { CONFIG_PATH } from '../../core/config.js';
import { readBytesSafe, readTextSafe, sha256 } from '../../core/safe-fs.js';
import { UNSAFE_BLOCK_CHAR, upsertBlock } from './blocks.js';
import { MANIFEST_PATH } from './paths.js';
import { mergePlatformPatch } from './platform-patch.js';
import type { ApplyStep, Plan } from './types.js';
import { isMissing } from '../errno.js';
import { diffTexts } from '../package.js';
import { SAFE_ARG, printedWord } from '../shell.js';

// Visible escapes for C0 controls except LF and TAB, DEL, C1 and bidi controls, so plan text can't move the
// cursor, erase lines or reorder what the reader sees.
// (blocks.ts's UNSAFE_BLOCK_CHAR, the one definition of that class).
const UNSAFE = new RegExp(UNSAFE_BLOCK_CHAR.source, 'g');
export function escapeControls(s: string): string {
  return s.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function lineCount(s: string): number {
  return s.split('\n').length;
}

// What a diff line shows of a text (Codex review A1-6): every unsafe character as its `\\u` escape, and a run of
// backslashes right before a `u` or an unsafe character doubled, so a literal `\\u2028` (or a backslash before an escaped
// control) never reads as the escape of a control: an odd run before `u` is an escape, an even one is text.
// Codex re-check R1-7, R4-11: each backslash run is one match, consumed whole, and the character after it is read in the
// callback, so no run is scanned again from each of its positions (a lookahead after `\\+` backtracked through the run at
// every start: quadratic in its length).
const SHOWN = new RegExp(`\\\\+|${UNSAFE_BLOCK_CHAR.source}`, 'g');
export function escapeShown(s: string): string {
  return s.replace(SHOWN, (m: string, at: number) => {
    if (!m.startsWith('\\')) return `\\u${m.charCodeAt(0).toString(16).padStart(4, '0')}`;
    const next = s.charAt(at + m.length);
    return next === 'u' || (next !== '' && UNSAFE_BLOCK_CHAR.test(next)) ? m + m : m;
  });
}

// The edit-distance bound of a file's diff (Codex review A1-7): past it, the file is shown as one whole-file
// replacement, every removed and added line visible, in linear time.
export const MAX_DIFF_EDITS = 2000;

function wholeFile(before: string, after: string): StructuredPatchHunk {
  const split = (s: string) => (s === '' ? [] : (s.endsWith('\n') ? s.slice(0, -1) : s).split('\n'));
  const old = split(before);
  const now = split(after);
  const lines = [
    ...old.map((l) => `-${l}`),
    ...(before !== '' && !before.endsWith('\n') ? ['\\ No newline at end of file'] : []),
    ...now.map((l) => `+${l}`),
    ...(after !== '' && !after.endsWith('\n') ? ['\\ No newline at end of file'] : []),
  ];
  // one-based starts on both sides (Codex re-check R1-13, R4-16): formatPatch itself prints a zero-line side as `-0,0`
  // (it subtracts one), as structuredPatch's own hunks have it; a start of 0 here printed `--1,0`.
  return { oldStart: 1, oldLines: old.length, newStart: 1, newLines: now.length, lines };
}

// The diff is computed from the texts themselves, then each line it shows is escaped (A1-6): escaping first could make
// two different texts equal.
function filePatch(path: string, before: string | null, after: string | null, full = false): string {
  const oldName = before === null ? '/dev/null' : `a/${path}`;
  const newName = after === null ? '/dev/null' : `b/${path}`;
  const context = full ? Math.max(lineCount(before ?? ''), lineCount(after ?? '')) + 1 : 3;
  const found = structuredPatch(oldName, newName, before ?? '', after ?? '', undefined, undefined, { context, maxEditLength: MAX_DIFF_EDITS });
  const patch: StructuredPatch = found ?? { oldFileName: oldName, newFileName: newName, oldHeader: undefined, newHeader: undefined, hunks: [wholeFile(before ?? '', after ?? '')] };
  const shown: StructuredPatch = {
    ...patch,
    oldFileName: escapeControls(oldName),
    newFileName: escapeControls(newName),
    hunks: patch.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => (l.startsWith('\\') ? l : l[0] + escapeShown(l.slice(1)))) })),
  };
  return formatPatch(shown, FILE_HEADERS_ONLY);
}

/**
 * The first line of `renderPlanDiff(root, plan)`: it names the plan's digest, so `izzy-ds apply` can tell the diff of
 * the plan.json beside it from another planning run's (Codex review A1-1, A2-3, A4-1).
 */
export function planDiffHeader(plan: Pick<Plan, 'command' | 'phase' | 'digest'>): string {
  return escapeControls(`# izzy-ds ${plan.command} (${plan.phase}), plan ${plan.digest}`);
}

/**
 * A line for each file of `steps` that no longer holds what the plan was computed from (plan.base): apply refuses the plan
 * as stale (review 1 U07). Advisory only (review 2 V10): a path it can't read (now a folder, say) is named as changed and
 * never throws before the question, so declining exits as it did before this check.
 */
export async function changedSincePlanned(root: string, plan: Pick<Plan, 'base'>, steps: readonly ApplyStep[]): Promise<string[]> {
  const paths = new Set(steps.flatMap((s) => ('path' in s ? [s.path] : s.kind === 'set-platform-config' ? [CONFIG_PATH] : [])));
  const out: string[] = [];
  for (const p of paths) {
    if (!Object.hasOwn(plan.base, p)) continue;
    let now: string | null | undefined = null; // undefined: it can't be read, so it isn't what the plan read
    try {
      now = sha256(await readBytesSafe(root, p));
    } catch (e) {
      now = isMissing(e) ? null : undefined;
    }
    if (now !== plan.base[p]) out.push(`${p} changed since the plan was made: apply refuses this plan as stale (plan again)`);
  }
  return out;
}

export async function renderPlanDiff(root: string, plan: Plan): Promise<string> {
  // contents earlier steps of this plan produce; null = deleted
  const virtual = new Map<string, string | null>();
  async function current(path: string): Promise<string | null> {
    if (virtual.has(path)) return virtual.get(path)!;
    try {
      return await readTextSafe(root, path);
    } catch (e) {
      if (isMissing(e)) return null; // ENOENT or ENOTDIR, as finalizePlan reads it
      throw e;
    }
  }

  // Codex pass 5 U1-4: every command a planner wrote is printed rooted and pinned (diffTexts), the plan keeping its form
  const printed = (texts: readonly string[]) => diffTexts(texts, root, plan.packageDir, plan.kitVersion);
  const out: string[] = [planDiffHeader(plan), ''];
  if (plan.notes.length > 0) out.push('## Notes', ...(await printed(plan.notes)).map((n) => `- ${n}`), '');

  out.push('## Changes', '');
  if (plan.steps.length === 0) out.push('(no file changes)', '');
  for (const s of plan.steps) {
    switch (s.kind) {
      case 'create': {
        const before = await current(s.path);
        out.push(filePatch(s.path, before, s.contents));
        virtual.set(s.path, s.contents);
        break;
      }
      case 'record':
        // issue #207: no patch, since there is none; the note (recordNote) says why
        out.push(`# record ${s.path}: no byte of it changes; its digest in ${MANIFEST_PATH} goes from ${s.was.digest} to ${s.digest}`, '');
        break;
      case 'integrate': {
        const before = s.before === '' ? null : s.before;
        const after = s.after === '' ? null : s.after; // an empty after removes the file, as finalizePlan and apply read it
        out.push(`# ${s.description}`, filePatch(s.path, before, after));
        virtual.set(s.path, after);
        break;
      }
      case 'delete': {
        const before = (await current(s.path)) ?? '';
        out.push(`# ${s.description}`, filePatch(s.path, before, null));
        virtual.set(s.path, null);
        break;
      }
      case 'run':
        // round 9, row 4: what changes while it runs can't be told from what it changes
        // review L05: each argument so its limits can be read; one the run allowlist's characters cover as it is (no
        // allowlisted command's preview changes), any other as one word of the reader's shell (issue #325)
        out.push(`$ ${s.command.map((a) => (SAFE_ARG.test(a) ? a : printedWord(a))).join(' ')}`, `# ${s.description}`, "# don't edit files while it runs: izzy-ds counts every change made meanwhile as the command's", '');
        break;
      case 'managed-block': {
        const before = await current(s.path);
        const after = upsertBlock(before ?? '', s.path, s.marker, s.block);
        out.push(filePatch(s.path, before, after, true));
        virtual.set(s.path, after);
        break;
      }
      case 'set-platform-config': {
        const before = await current(CONFIG_PATH);
        if (before === null) {
          out.push(`# set platforms.${s.platform} in ${CONFIG_PATH}: the file does not exist yet`, '');
          break;
        }
        const after = mergePlatformPatch(before, s.platform, s.patch);
        out.push(filePatch(CONFIG_PATH, before, after, true));
        virtual.set(CONFIG_PATH, after);
        break;
      }
    }
  }

  if (plan.hooks.length > 0) {
    out.push('## Hooks this plan installs', '');
    for (const h of plan.hooks) {
      out.push(`- ${h.agent} (${h.owner}) ${h.file}: ${h.event}${h.matcher === null ? '' : ` [${h.matcher}]`}, timeout ${h.timeout}`, `  ${h.command}`);
    }
    out.push('');
  }
  if (plan.conflicts.length > 0) {
    const reasons = await printed(plan.conflicts.map((c) => c.reason));
    out.push('## Conflicts (not applied)', '', ...plan.conflicts.map((c, i) => `${c.path}: ${reasons[i]}`), '');
  }
  if (plan.next.length > 0) out.push('## After apply', ...(await printed(plan.next)).map((n) => `- ${n}`), '');
  return escapeControls(out.join('\n'));
}
