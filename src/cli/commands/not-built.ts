// Commands registered before they are built, so a command izzy-ds itself names is never commander's "unknown command"
// (W1 Next.js run, M1; PR #21 review, ruling 2). `scan` prints the web adapter's NotBuiltError message, which names the
// setup guide. `hook` is what the Claude Code and Codex hook entries setup installs run on every agent edit: until it is
// built (Task 17) it exits 0 and prints nothing, so an edit is never blocked. Every other one exits 2 saying it isn't
// built yet in this version. Each accepts any options and arguments, so the line a plan or the AGENTS.md block names
// reaches this message rather than an option error. `init` is built (Plan 3 Task 12, src/cli/commands/init.ts).
import type { Command } from 'commander';
import pkg from '../../../package.json' with { type: 'json' };
import { SCAN_NOT_BUILT } from '../../adapters/web/index.js';
import { exitCodeTwo, processIO } from '../command-io.js';

const notYet = `this command isn't built yet in izzy-ds ${pkg.version}`;
export const NOT_BUILT = {
  scan: { description: 'scan a project for adoption (not built yet: prints the setup guide)', message: SCAN_NOT_BUILT },
  trust: { description: 'trust this repository for the izzy-ds hook (not built yet)', message: notYet },
  update: { description: 'plan an update of the config or the kit (not built yet)', message: notYet },
  adopt: { description: 'plan adopting izzy-ds in an existing project (not built yet)', message: notYet },
  migrate: { description: 'plan a migration wave (not built yet)', message: notYet },
  remove: { description: 'plan removing izzy-ds (not built yet)', message: notYet },
  doctor: { description: 'diagnose the setup (not built yet)', message: notYet },
  attest: { description: 'record a component review (not built yet)', message: notYet },
} as const;

/** 2, with one `izzy-ds <name>: <not-built message>` line on `err`. */
export function notBuiltCommand(name: keyof typeof NOT_BUILT, o: { err: (s: string) => void }): 2 {
  o.err(`izzy-ds ${name}: ${NOT_BUILT[name].message}\n`);
  return 2;
}

export function register(program: Command): void {
  for (const name of Object.keys(NOT_BUILT) as (keyof typeof NOT_BUILT)[]) {
    program
      .command(name)
      .description(NOT_BUILT[name].description)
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
