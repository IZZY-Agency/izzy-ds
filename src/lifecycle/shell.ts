// One POSIX shell word (PR #21 review), for what only a POSIX shell reads: a stored next step (localCli), the generated CI
// workflow's run lines (ci/workflow.ts), and chmod, chown and sudo ways out (user-dir.ts, apply.ts). A command printed for
// a reader, whose shell may be PowerShell, takes its words from printedWord below (issue #325). A word of
// letters, digits and `@ + . _ / -` stays as it is; anything else is single-quoted, each `'` as `'\''`.
import { Buffer } from 'node:buffer';
import { UNSAFE_BLOCK_CHAR } from './plan/blocks.js';

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
// Issue #27 (PR #37 review G05). Invariant: a printed word names the same bytes after the CLI's line() escapes the text for
// the terminal. line() shows each character of UNSAFE_BLOCK_CHAR (C0 but TAB and LF, DEL, C1, bidi controls) as visible
// `\uXXXX` text, which a shell reads literally; so in a word holding one, each such character is printed as
// `"$(printf '\ooo…')"` (its UTF-8 bytes in octal), which sh, bash, zsh, dash and fish all read back as the character, and
// the rest single-quoted as before. The printed text then holds no character line() rewrites.
const UNSAFE_IN_WORD = new RegExp(`(${UNSAFE_BLOCK_CHAR.source})`, 'u');
const printfOf = (c: string) => `"$(printf '${[...Buffer.from(c, 'utf8')].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join('')}')"`;
/**
 * The characters of a run argument the run allowlist (plan/run.ts) takes without a typed check: none is shell syntax, even
 * where cross-spawn routes a Windows `.cmd` shim through cmd.exe. The plan's preview shows such an argument as it is and
 * any other through printedWord (review L05), so no allowlisted command's preview changes. One definition, for both.
 */
export const SAFE_ARG = /^[A-Za-z0-9@._/:=,+-]+$/;
export const shellWord = (s: string): string => {
  if (/^[A-Za-z0-9@+._/-]+$/.test(s)) return s;
  if (!UNSAFE_IN_WORD.test(s)) return quoted(s);
  return s
    .split(new RegExp(UNSAFE_IN_WORD.source, 'gu'))
    .map((part, i) => (i % 2 === 1 ? printfOf(part) : part === '' ? '' : quoted(part)))
    .join('');
};

// Codex re-check R1-10, R3-11, R4-12: a printed izzy-ds command line is read by the developer's own shell. On Windows that
// is PowerShell (the default shell of Windows Terminal and of VS Code on Windows, and the shell of the Windows CI leg's
// `run:` steps); everywhere else a POSIX shell. The two quote differently: PowerShell has no `\'` escape and reads a
// single-quoted string literally, each quote doubled, and it takes the typographic single quotes U+2018, U+2019, U+201A
// and U+201B as quotes too (about_Quoting_Rules), so each is doubled as well. PowerShell also runs a quoted executable only
// through the call operator, `& '<path>' …`, so a quoted launcher gets one.
export type PrintShell = 'posix' | 'powershell';
/** The shell that reads what izzy-ds prints on `platform`: PowerShell on Windows, else a POSIX shell. */
export const printShell = (platform: NodeJS.Platform = process.platform): PrintShell => (platform === 'win32' ? 'powershell' : 'posix');

const PS_QUOTE = /['‘’‚‛]/g;
/** One PowerShell argument: letters, digits and `. _ / \ : -` (and `@ +` after the first character) as they are, else single-quoted. */
// Issue #27: a word holding a character line() escapes is one double-quoted string instead, each such character as
// `$([char]0xNNNN)`, and `$`, the backtick and the double quotes PowerShell reads as quotes (`"`, U+201C, U+201D, U+201E)
// escaped with a backtick, so the printed text names the same characters.
const PS_DOUBLE_SPECIAL = /[$`"\u201c\u201d\u201e]/;
export const psWord = (s: string): string => {
  if (/^[A-Za-z0-9._/\\:-][A-Za-z0-9@+._/\\:-]*$/.test(s)) return s;
  if (!UNSAFE_IN_WORD.test(s)) return `'${s.replace(PS_QUOTE, (q) => q + q)}'`;
  const body = [...s].map((c) => (UNSAFE_IN_WORD.test(c) ? `$([char]0x${c.charCodeAt(0).toString(16).padStart(4, '0')})` : PS_DOUBLE_SPECIAL.test(c) ? `\`${c}` : c)).join('');
  return `"${body}"`;
};

/** One argument of a printed command line, quoted for `shell`. */
export const printedWord = (s: string, shell: PrintShell = printShell()): string => (shell === 'powershell' ? psWord(s) : shellWord(s));
/** printedWord, but a word `plain` matches, whose characters a POSIX shell takes inside a word as they are, stays bare there (issues #154, #325). */
export const printedUnless = (plain: RegExp, s: string, shell: PrintShell = printShell()): string => (shell === 'posix' && plain.test(s) ? s : printedWord(s, shell));

/**
 * A printed command's executable (a path) as the first word of a line `shell` runs: printedWord's form, and in PowerShell
 * a quoted one after the call operator `&`.
 */
export const printedExe = (exe: string, shell: PrintShell = printShell()): string => {
  const word = printedWord(exe, shell);
  // review 1 L08: a double-quoted word (one holding a character line() escapes) is quoted too
  return shell === 'powershell' && (word.startsWith("'") || word.startsWith('"')) ? `& ${word}` : word;
};
