import { Command } from 'commander';
import { registerToolsCommand } from './commands/tools.js';
import pkg from '../../package.json' with { type: 'json' };

export function buildProgram(): Command {
  const program = new Command('izzy-ds');
  program.version(pkg.version).exitOverride();
  registerToolsCommand(program);
  return program;
}
