// `izzy-ds [--root <dir>] build`: runs every registered generator for the repo's role and writes what they produce
// (src/build/run-build.ts).
import type { Command } from 'commander';
import { runBuild, unownedOrphan } from '../../build/run-build.js';
import { loadConfig } from '../../core/config.js';
import type { Generator } from '../../core/seams.js';
import { exitCodeTwo, processIO } from '../command-io.js';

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
}): Promise<0 | 2> {
  try {
    const root = o.findRoot === undefined ? o.root : await o.findRoot();
    const config = await loadConfig(root);
    const { written, removed, unowned } = await runBuild(root, config, o.generators);
    o.out(`izzy-ds build: wrote ${written.length} files${removed.length > 0 ? `, removed ${removed.length}` : ''}\n`);
    for (const rel of unowned) o.out(`izzy-ds build: ${oneLine(unownedOrphan(rel))}\n`); // listed, never removed
    return 0;
  } catch (err) {
    o.err(`izzy-ds build: ${oneLine(err instanceof Error ? err.message : String(err))}\n`);
    return 2;
  }
}

export function register(program: Command): void {
  program
    .command('build')
    .description('write the generated files: platform token outputs, dist/registry.json, the DESIGN.md frontmatter and the impeccable sidecar')
    .exitOverride(exitCodeTwo)
    .action(async (_opts: unknown, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      process.exitCode = await buildCommand({ root: io.root, ...(io.findRoot === undefined ? {} : { findRoot: io.findRoot }), out: io.out, err: io.err });
    });
}
