import type { CommanderError } from 'commander';

export interface CommandIO {
  root: string;
  out(s: string): void;
  err(s: string): void;
  env: NodeJS.ProcessEnv;
  today(): string; // UTC YYYY-MM-DD
}

export function processIO(): CommandIO {
  return {
    root: process.cwd(),
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    env: process.env,
    today: () => new Date().toISOString().slice(0, 10),
  };
}

/** The .exitOverride callback: usage errors exit 2, --help exits 0. */
export function exitCodeTwo(err: CommanderError): never {
  process.exit(err.exitCode === 0 ? 0 : 2);
}
