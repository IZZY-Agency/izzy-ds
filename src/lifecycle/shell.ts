// One shell word for every command line izzy-ds prints or renders (PR #21 review): a printed next step (localCli), the
// generated CI workflow's run lines (ci/workflow.ts) and the ways out that name a path (user-dir.ts, apply.ts). A word of
// letters, digits and `@ + . _ / -` stays as it is; anything else is single-quoted, each `'` as `'\''`.
export const shellWord = (s: string): string => (/^[A-Za-z0-9@+._/-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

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
export const psWord = (s: string): string => (/^[A-Za-z0-9._/\\:-][A-Za-z0-9@+._/\\:-]*$/.test(s) ? s : `'${s.replace(PS_QUOTE, (q) => q + q)}'`);

/** One argument of a printed command line, quoted for `shell`. */
export const printedWord = (s: string, shell: PrintShell = printShell()): string => (shell === 'powershell' ? psWord(s) : shellWord(s));

/**
 * A printed command's executable (a path) as the first word of a line `shell` runs: printedWord's form, and in PowerShell
 * a quoted one after the call operator `&`.
 */
export const printedExe = (exe: string, shell: PrintShell = printShell()): string => {
  const word = printedWord(exe, shell);
  return shell === 'powershell' && word.startsWith("'") ? `& ${word}` : word;
};
