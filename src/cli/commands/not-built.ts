// `izzy-ds init` and `izzy-ds scan`, registered before they are built (W1 Next.js run, M1): each prints the web
// adapter's NotBuiltError message, which names the setup guide, and exits 2, instead of commander's "unknown command".
import type { Command } from 'commander';
import { INSTALL_STEPS_NOT_BUILT, SCAN_NOT_BUILT } from '../../adapters/web/index.js';
import { exitCodeTwo, processIO } from '../command-io.js';

const NOT_BUILT = {
  init: { description: 'set up izzy-ds in a project (not built yet: prints the setup guide)', message: INSTALL_STEPS_NOT_BUILT },
  scan: { description: 'scan a project for adoption (not built yet: prints the setup guide)', message: SCAN_NOT_BUILT },
} as const;

/** 2, with one `izzy-ds <name>: <not-built message>` line on `err`. */
export function notBuiltCommand(name: keyof typeof NOT_BUILT, o: { err: (s: string) => void }): 2 {
  o.err(`izzy-ds ${name}: ${NOT_BUILT[name].message}\n`);
  return 2;
}

export function register(program: Command): void {
  for (const name of ['init', 'scan'] as const) {
    program
      .command(name)
      .description(NOT_BUILT[name].description)
      .exitOverride(exitCodeTwo)
      .action(() => {
        process.exitCode = notBuiltCommand(name, { err: processIO().err });
      });
  }
}
