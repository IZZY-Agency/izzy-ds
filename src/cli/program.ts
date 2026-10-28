import { Command } from 'commander';
import pkg from '../../package.json' with { type: 'json' };
import { register as registerBuild } from './commands/build.js';
import { register as registerCheck } from './commands/check.js';

export function buildProgram(): Command {
  const program = new Command('izzy-ds');
  program.version(pkg.version).exitOverride();
  registerBuild(program);
  registerCheck(program);
  return program;
}
