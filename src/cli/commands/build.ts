// `izzy-ds [--root <dir>] build`: runs every registered generator for the repo's role and writes what they produce
// (src/build/run-build.ts).
import type { Command } from 'commander';
import { runBuild, unownedOrphan } from '../../build/run-build.js';
import { loadConfig } from '../../core/config.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { REGISTRY_PATH } from '../../core/registry.js';
import type { Generator } from '../../core/seams.js';
import { exitCodeTwo, processIO } from '../command-io.js';
import { onlyDeletePaths } from '../../lifecycle/plan/run.js';
import { printedTexts } from '../../lifecycle/package.js';

// Control characters in a message (a newline from a hostile token file name, a terminal escape, a bidi override that
// reorders what the reader sees, a line or paragraph separator) are shown escaped as \u{XXXX}, so the error is one line
// that can't drive the terminal. The same set and form as Plan 2's escapeControls (src/check/format.ts); the two become
// one src/core/escape.ts helper once both branches land.
const TERMINAL_CONTROL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu;
const oneLine = (s: string) =>
  s.replace(TERMINAL_CONTROL, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`);

/**
 * 0 with one `izzy-ds build: wrote <n> files[, removed <m>]` line on `out`, or 2 with one `izzy-ds build: <message>`
 * line on `err`, never a stack. The expected failures (ConfigError, TokenSourceError, KitFileError,
 * NameCollisionError, UnsafePathError, DesignMdError, HarnessError and BuildError) say what to fix in their message;
 * any other error is reported the same way, by its message only.
 */
export async function buildCommand(o: {
  root: string;
  findRoot?: () => Promise<string>; // the CLI's root discovery (project-root.ts); absent: `root` is the root
  out: (s: string) => void;
  err: (s: string) => void;
  generators?: readonly Generator[];
  // `--only-delete=<p>,<p>`: the deletions the approved plan named (Codex re-check R4-5); absent: no limit
  onlyDelete?: string;
  // `--only-write=<p>,<p>`: the destinations outside tokens-dist/ the approved plan named (Codex re-check 4 T3-6, T4-2)
  onlyWrite?: string;
}): Promise<0 | 2> {
  // set once the config is loaded: a message before that names no izzy-ds command (each one is made from the config)
  let project: { root: string; packageDir: string } | undefined;
  try {
    const root = o.findRoot === undefined ? o.root : await o.findRoot();
    const config = await loadConfig(root);
    project = { root, packageDir: config.packageDir };
    const { written, removed, unowned } = await runBuild(root, config, o.generators, {
      ...(o.onlyDelete === undefined ? {} : { allowDeletes: onlyDeletePaths(o.onlyDelete) }),
      ...(o.onlyWrite === undefined ? {} : { allowWrites: onlyDeletePaths(o.onlyWrite) }),
    });
    o.out(`izzy-ds build: wrote ${written.length} files${removed.length > 0 ? `, removed ${removed.length}` : ''}\n`);
    for (const rel of unowned) o.out(`izzy-ds build: ${oneLine(unownedOrphan(rel))}\n`); // listed, never removed
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // the error line is the reader's: each izzy-ds command a message names in cliCommand's form is rewritten for the
    // reader's folder, as apply prints its next steps (printedTexts)
    // escaped first, then the seam, which inserts the printed command as apply prints it (PR #37 review G05)
    const text = project === undefined ? oneLine(message) : (await printedTexts(project.root, project.packageDir, undefined, o.root))(oneLine(message));
    o.err(`izzy-ds build: ${text}\n`);
    return 2;
  }
}

export function register(program: Command): void {
  program
    .command('build')
    .description(`write the generated files: platform token outputs, ${REGISTRY_PATH}, the DESIGN.md frontmatter and the impeccable sidecar`)
    .exitOverride(exitCodeTwo)
    .option('--only-delete <paths>', "delete only these generated files, comma-separated (the form an approved setup plan's build step runs)")
    .option('--only-write <paths>', `write outside ${OUTPUT_DIR}/ only these files, comma-separated (the form an approved setup plan's build step runs)`)
    .action(async (opts: { onlyDelete?: string; onlyWrite?: string }, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      const only = { ...(opts.onlyDelete === undefined ? {} : { onlyDelete: opts.onlyDelete }), ...(opts.onlyWrite === undefined ? {} : { onlyWrite: opts.onlyWrite }) };
      process.exitCode = await buildCommand({ root: io.root, ...(io.findRoot === undefined ? {} : { findRoot: io.findRoot }), out: io.out, err: io.err, ...only });
    });
}
