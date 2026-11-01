import type { CommanderError } from 'commander';
import { projectRoot } from './project-root.js';

export interface CommandIO {
  root: string;
  // finds the project root (project-root.ts) once the command's flags are valid; absent: `root` is the root
  findRoot?: () => Promise<string>;
  out(s: string): void;
  err(s: string): void;
  env: NodeJS.ProcessEnv;
  today(): string; // UTC YYYY-MM-DD
}

/** The process's IO; the root is found from the current folder, or is the global `--root` when given. */
export function processIO(rootOption?: string): CommandIO {
  return {
    root: process.cwd(),
    findRoot: () => projectRoot(process.cwd(), rootOption),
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
