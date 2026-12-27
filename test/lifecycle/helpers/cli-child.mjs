// Test-only `izzy-ds` for the follow helper (helpers/follow.ts, Task 3, round 17): the CLI's `izzy-ds apply`, as a process,
// from the sources (applyCommand with the process's own IO: the folder it runs in is the repo, its environment is the
// run's). It serves `[--root <dir>] apply`, `apply --yes`, `apply --rollback` and `apply --rollback --adopt`, the commands a way out names;
// anything else exits 2. Its run steps run nothing (a test input). Run with --experimental-transform-types; the hook maps
// `.js` imports to `.ts` files.
import { register } from 'node:module';

register(new URL('./ts-resolve.mjs', import.meta.url));
const { applyCommand } = await import(new URL('../../../src/cli/commands/apply.ts', import.meta.url).href);
const { leave, written } = await import(new URL('../../../src/cli/command-io.ts', import.meta.url).href);

// Codex review A2-11: a leading global `--root <dir>`, as the real CLI takes it (the project root; the shell's folder stays
// io.root, as processIO keeps it)
const argv = process.argv.slice(2);
const rootGiven = argv[0] === '--root' ? argv[1] : undefined;
const args = rootGiven === undefined ? argv : argv.slice(2);
const known = new Set(['--yes', '--rollback', '--adopt']);
if (args[0] !== 'apply' || args.slice(1).some((a) => !known.has(a) && !/^--report-ms=\d+$/.test(a))) {
  process.stderr.write(`izzy-ds (test): only apply [--yes] [--rollback [--adopt]] is served here, not ${args.join(' ')}\n`);
  process.exit(2);
}
const io = {
  root: process.cwd(),
  env: process.env,
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
  print: (to, s) => written(to === 'out' ? process.stdout : process.stderr, s),
  today: () => '2026-11-13',
  ...(rootGiven === undefined ? {} : { findRoot: async () => rootGiven }),
};
const runner = async () => ({ code: 0, stderr: '' }); // test input: no command is run
const reportMs = Number(argv.find((a) => a.startsWith('--report-ms='))?.slice('--report-ms='.length)) || undefined; // how long a report may take (a test input)
leave(await applyCommand({ yes: args.includes('--yes'), rollback: args.includes('--rollback'), adopt: args.includes('--adopt') }, io, { runner, reportMs }));
