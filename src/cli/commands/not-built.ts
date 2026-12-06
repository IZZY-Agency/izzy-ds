// Commands registered before they are built, so a command izzy-ds itself names is never commander's "unknown command"
// (W1 Next.js run, M1; PR #21 review, ruling 2). `hook` is what the Claude Code and Codex hook entries setup installs run on every agent edit: until it is
// built (Task 21) it exits 0 and prints nothing, so an edit is never blocked. Every other one exits 2 saying it isn't
// built yet in this version. Each accepts any options and arguments, so the line a plan or the AGENTS.md block names
// reaches this message rather than an option error. `init` is built (Plan 3 Task 12, src/cli/commands/init.ts), and so is
// `adopt` (Task 13, src/cli/commands/adopt.ts), whose run with no flags is the adoption scan: there is no `scan` command,
// `attest` (Plan 2 Task 13, src/cli/commands/attest.ts), `update` (Plan 3 Task 14, src/cli/commands/update.ts),
// `migrate` (Plan 3 Task 15, src/cli/commands/migrate.ts), `remove` (Plan 3 Task 16, src/cli/commands/remove.ts) and
// `doctor` (Plan 3 Task 22, src/cli/commands/doctor.ts). So the list is empty now: only `hook` is a stub.
import type { Command } from 'commander';
import pkg from '../../../package.json' with { type: 'json' };
import { exitCodeTwo, processIO } from '../command-io.js';

// A command registered before it is built goes here, with the message it prints: `this command isn't built yet in
// izzy-ds ${pkg.version}`. Every command but `hook` is built now, so the list is empty; the loop below, the skill's
// "Not built in this version" line (test/repo/skill.test.ts) and the exit-code test all read it and accept that.
export const NOT_BUILT: Readonly<Record<string, { description: string; message: string }>> = {};

/** 2, with one `izzy-ds <name>: <not-built message>` line on `err`. */
export function notBuiltCommand(name: string, o: { err: (s: string) => void }): 2 {
  o.err(`izzy-ds ${name}: ${NOT_BUILT[name]?.message ?? `this command isn't built yet in izzy-ds ${pkg.version}`}\n`);
  return 2;
}

export function register(program: Command): void {
  for (const name of Object.keys(NOT_BUILT)) {
    program
      .command(name)
      .description(NOT_BUILT[name]!.description)
      .allowUnknownOption()
      .allowExcessArguments()
      .exitOverride(exitCodeTwo)
      .action(() => {
        process.exitCode = notBuiltCommand(name, { err: processIO().err });
      });
  }
  // the hook entries' command: silent, exit 0, whatever the agent passes (an edit is never blocked)
  program
    .command('hook')
    .description('the edit-tier check the agent hooks run (not built yet: exits 0 and prints nothing)')
    .allowUnknownOption()
    .allowExcessArguments()
    .exitOverride(exitCodeTwo)
    .action(() => {
      process.exitCode = 0;
    });
}
