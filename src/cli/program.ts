import { Command } from 'commander';
import pkg from '../../package.json' with { type: 'json' };

export function buildProgram(): Command {
  const program = new Command('izzy-ds');
  program.version(pkg.version).exitOverride();
  return program;
}
