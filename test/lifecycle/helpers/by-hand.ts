// Test-only: follows the by-hand way out a refusal names when a transaction's per-user record is lost (Task 3, round 15,
// rows 3 and 4), exactly as printed: one numbered list, `1. … ; 2. …`, each step one of
//   copy <copy> to <path> | delete <path> | delete the folder <path> if it is empty | set "pending" to null in <journal> |
//   delete <staging folder> and everything in it
// with every path repo-relative, as one shell word (single-quoted when it needs it). A step it can't read fails the test.
// Every path it touches is under `root`, a test repo. Returns the steps, as printed.
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const WORD = `('(?:[^']|'\\\\'')*'|[^\\s;']+)`;
const unquote = (w: string) => (w.startsWith("'") ? w.slice(1, -1).replace(/'\\''/g, "'") : w);

/** The numbered steps of `message`'s by-hand way out, as printed. */
export function byHandSteps(message: string): string[] {
  const m = /undo it by hand: (1\. .*)$/.exec(message);
  if (m === null) throw new Error(`no numbered by-hand steps in: ${message}`);
  const steps = m[1]!.split(/; (?=\d+\. )/);
  return steps.map((s, i) => {
    const n = `${i + 1}. `;
    if (!s.startsWith(n)) throw new Error(`step ${i + 1} isn't numbered ${i + 1}: ${s}`);
    return s.slice(n.length);
  });
}

/** Runs each step of `message`'s by-hand way out in `root`, as a person following it would. */
export function followByHand(root: string, message: string): string[] {
  const steps = byHandSteps(message);
  const at = (w: string) => path.join(root, ...unquote(w).split('/'));
  for (const step of steps) {
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^copy ${WORD} to ${WORD}$`).exec(step)) !== null) copyFileSync(at(m[1]!), at(m[2]!));
    else if ((m = new RegExp(`^delete the folder ${WORD} if it is empty$`).exec(step)) !== null) {
      if (existsSync(at(m[1]!)) && readdirSync(at(m[1]!)).length === 0) rmdirSync(at(m[1]!));
    } else if ((m = new RegExp(`^delete ${WORD} and everything in it$`).exec(step)) !== null) rmSync(at(m[1]!), { recursive: true, force: true });
    else if ((m = new RegExp(`^set "pending" to null in ${WORD}$`).exec(step)) !== null) {
      const journal = JSON.parse(readFileSync(at(m[1]!), 'utf8')) as Record<string, unknown>;
      writeFileSync(at(m[1]!), `${JSON.stringify({ ...journal, pending: null }, null, 2)}\n`);
    } else if ((m = new RegExp(`^delete ${WORD}$`).exec(step)) !== null) rmSync(at(m[1]!), { force: true });
    else throw new Error(`a by-hand step this helper can't follow: ${step}`);
  }
  return steps;
}
