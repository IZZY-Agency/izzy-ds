// `izzy-ds build [--root <dir>]`: runs every registered generator for the repo's role and writes what they produce
// (src/build/run-build.ts).
import path from 'node:path';
import type { Command } from 'commander';
import { runBuild } from '../../build/run-build.js';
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
  out: (s: string) => void;
  err: (s: string) => void;
  generators?: readonly Generator[];
}): Promise<0 | 2> {
  try {
    const config = await loadConfig(o.root);
    const { written, removed, kept } = await runBuild(o.root, config, o.generators);
    o.out(`izzy-ds build: wrote ${written.length} files${removed.length > 0 ? `, removed ${removed.length}` : ''}\n`);
    for (const rel of kept) {
      o.out(`izzy-ds build: kept ${oneLine(rel)}: izzy-ds no longer generates it, but it isn't the mirror izzy-ds wrote; delete it by hand once you've kept what you need\n`);
    }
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
    .option('--root <dir>', 'the repo root (default: the current directory)')
    .exitOverride(exitCodeTwo)
    .action(async (opts: { root?: string }) => {
      const io = processIO();
      process.exitCode = await buildCommand({ root: path.resolve(io.root, opts.root ?? '.'), out: io.out, err: io.err });
    });
}
