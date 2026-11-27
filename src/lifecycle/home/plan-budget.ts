// The size of a whole plan, counted before plan.json or plan.diff is built (PR #21 re-check R4-10; A4-12 counted only
// the new mirror and copy text). Both files are single strings, and V8's longest string is 2^29 - 24 characters, so a
// sync (or a consumer's init) whose plan can't be written is a PlanError at planning time, never a failed stringify or
// a RangeError while rendering. Every step is counted: the pin integrate's two config texts, and in plan.diff every
// file a step replaces or deletes (its text as on disk, which renderPlanDiff reads), each as it is escaped there.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { UnsafePathError, readTextCapped } from '../../core/safe-fs.js';
import { UNSAFE_BLOCK_CHAR } from '../plan/blocks.js';
import { MAX_DIFF_EDITS } from '../plan/diff.js';
import { PlanError, type ApplyStep } from '../plan/types.js';
import { isMissing } from '../errno.js';
import { MAX_PLAN_TEXT_CHARS } from './limits.js';

const UNSAFE = new RegExp(UNSAFE_BLOCK_CHAR.source, 'g');

/** The characters JSON.stringify(t) takes, without building it: `"`, `\` and the short escapes add 1, other C0 and lone surrogates 5. */
export function jsonLength(t: string): number {
  let n = t.length + 2;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d) n += 1;
    else if (c < 0x20) n += 5;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const d = t.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
      else n += 5;
    } else if (c >= 0xdc00 && c <= 0xdfff) n += 5;
  }
  return n;
}

// At most how many characters plan.diff shows of `t` (diff.ts escapeShown): every unsafe character as a 6-character
// escape, a backslash at most doubled, and each line's prefix and newline.
interface Shown {
  chars: number;
  lines: number;
}
const NONE: Shown = { chars: 0, lines: 0 };
function shownLength(t: string | null): Shown {
  if (t === null) return NONE;
  let chars = t.length;
  UNSAFE.lastIndex = 0;
  while (UNSAFE.exec(t) !== null) chars += 5;
  let lines = 1;
  for (let i = t.indexOf('\n'); i !== -1; i = t.indexOf('\n', i + 1)) lines++;
  for (let i = t.indexOf('\\'); i !== -1; i = t.indexOf('\\', i + 1)) chars++;
  return { chars: chars + 2 * lines, lines };
}
const plus = (...xs: Shown[]): Shown => ({ chars: xs.reduce((n, x) => n + x.chars, 0), lines: xs.reduce((n, x) => n + x.lines, 0) });

// A hunk header (`@@ -<n>,<n> +<n>,<n> @@`) and a "\ No newline" line take at most this many characters.
const HUNK_HEADER = 64;
// The file headers and a run step's or a hook's lines, per step.
const STEP_OVERHEAD = 256;
// What upsertBlock adds around a block: its two marker lines and the newlines between.
const MARKERS: Shown = { chars: 512, lines: 4 };

// At most how many characters plan.diff takes for one file shown from `before` to `after`: each side's shown text, a
// hunk header for each changed run (never more than the edit bound allows, or one per line), the headers.
function filePatchLength(rel: string, b: Shown, a: Shown): number {
  const hunks = Math.min(MAX_DIFF_EDITS + 1, b.lines + a.lines + 1);
  return b.chars + a.chars + hunks * HUNK_HEADER + 12 * rel.length + STEP_OVERHEAD;
}

export function overBudget(max: number): PlanError {
  return new PlanError(
    'invalid',
    `the home's files make a plan of more than ${max} characters of file text (each mirrored file, each copy of it at the root and below packageDir, and in plan.diff each file the plan replaces or deletes, as plan.json and plan.diff escape them); nothing was planned or written. Make the home's files smaller`,
  );
}

/**
 * Refuses (PlanError('invalid'), nothing read past the budget) a plan whose plan.json file text or plan.diff would pass
 * `max` characters: the plan's own text of every create, managed block and integrate (both sides), as JSON escapes it,
 * and for plan.diff the same files shown against what is there before each step (an earlier step's text, else the plain
 * file on disk, read never past what the budget still allows), each escaped as the diff escapes it.
 */
export async function assertPlanBudget(root: string, steps: readonly ApplyStep[], max: number = MAX_PLAN_TEXT_CHARS): Promise<void> {
  let plan = 0;
  let diff = 0;
  // what an earlier step leaves at a path, measured as the diff shows it (NONE: no file)
  const planned = new Map<string, Shown>();
  const check = () => {
    if (plan > max || diff > max) throw overBudget(max);
  };
  // what renderPlanDiff starts from at `rel`: an earlier step's text, else the plain file's on disk
  const before = async (rel: string): Promise<Shown> => planned.get(rel) ?? shownLength(await diskText(root, rel, max - diff, max));
  for (const s of steps) {
    switch (s.kind) {
      case 'create': {
        plan += jsonLength(s.contents);
        check();
        const after = shownLength(s.contents);
        diff += filePatchLength(s.path, await before(s.path), after);
        planned.set(s.path, after);
        break;
      }
      case 'managed-block': {
        plan += jsonLength(s.block);
        check();
        // upsertBlock keeps the text around the block: never longer than the old text, the block and the markers
        const was = await before(s.path);
        const after = plus(was, shownLength(s.block), MARKERS);
        diff += filePatchLength(s.path, was, after);
        planned.set(s.path, after);
        break;
      }
      case 'integrate': {
        plan += jsonLength(s.before) + jsonLength(s.after);
        check();
        const after = shownLength(s.after === '' ? null : s.after);
        diff += filePatchLength(s.path, shownLength(s.before === '' ? null : s.before), after);
        planned.set(s.path, after);
        break;
      }
      case 'delete': {
        diff += filePatchLength(s.path, await before(s.path), NONE);
        planned.set(s.path, NONE);
        break;
      }
      default:
        diff += STEP_OVERHEAD;
    }
    check();
  }
}

// The text of the plain file at `rel`, or null when there is none (missing, or not a regular file: finalizePlan reports
// that step). A file whose UTF-8 bytes can't fit in `left` characters (a UTF-16 unit takes at most 3 bytes) is past the
// budget unread; a file that grew past its size while being read too.
async function diskText(root: string, rel: string, left: number, max: number): Promise<string | null> {
  let size: number;
  try {
    const st = await lstat(path.join(root, ...rel.split('/')));
    if (!st.isFile()) return null;
    size = st.size;
  } catch (err) {
    if (isMissing(err) || (err as NodeJS.ErrnoException | null)?.code === 'ENOTDIR') return null;
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (typeof code !== 'string') throw err;
    throw new PlanError('invalid', `${rel} can't be read (${code}); make it a readable plain file or folder, or remove it, then run the command again`);
  }
  if (size > 3 * Math.max(left, 0)) throw overBudget(max);
  try {
    const read = await readTextCapped(root, rel, size);
    if (read.tooLarge) throw overBudget(max); // it grew while being read
    return read.text;
  } catch (err) {
    if (err instanceof PlanError) throw err;
    // a link or a folder on the way, or the file gone meanwhile: finalizePlan reports that step
    if (err instanceof UnsafePathError || isMissing(err)) return null;
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (typeof code !== 'string') throw err;
    throw new PlanError('invalid', `${rel} can't be read (${code}); make it a readable plain file or folder, or remove it, then run the command again`);
  }
}
