// The CLI's one entry: parses argv with the program and turns what happened into the process exit code. Usage errors and
// failures exit 2 (commander has printed its own message; any other error is printed here, escaped); a command that set
// process.exitCode keeps it. index.ts runs it; tests drive the real command tree through it.
import { CommanderError, type Command } from 'commander';
import { escapeControls } from '../check/format.js';

export async function runCli(program: Command, argv: readonly string[], stderr: (s: string) => void = (s) => void process.stderr.write(s)): Promise<number> {
  try {
    await program.parseAsync([...argv]);
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode === 0 ? 0 : 2; // commander already printed its own message
    // escaped: the message may carry repo text, which must not reach the terminal as control sequences
    stderr(`error: ${escapeControls(err instanceof Error ? err.message : String(err))}\n`);
    return 2;
  }
  return typeof process.exitCode === 'number' ? process.exitCode : 0;
}
