import { Command } from 'commander';
import pkg from '../../package.json' with { type: 'json' };
import { register as registerAdopt } from './commands/adopt.js';
import { register as registerApply } from './commands/apply.js';
import { register as registerAttest } from './commands/attest.js';
import { register as registerBuild } from './commands/build.js';
import { register as registerCheck } from './commands/check.js';
import { register as registerDoctor } from './commands/doctor.js';
import { register as registerInit } from './commands/init.js';
import { register as registerMigrate } from './commands/migrate.js';
import { register as registerNotBuilt } from './commands/not-built.js';
import { register as registerRemove } from './commands/remove.js';
import { register as registerSync } from './commands/sync.js';
import { registerToolsCommand, type ToolsDeps } from './commands/tools.js';
import { register as registerTrust } from './commands/trust.js';
import { register as registerUpdate } from './commands/update.js';
import { register as registerWeb } from './commands/web.js';

/** `deps.tools`: the tools command's transport and IO, for tests that drive the real tree. */
export function buildProgram(deps: { tools?: ToolsDeps } = {}): Command {
  const program = new Command('izzy-ds');
  program
    .version(pkg.version)
    .option('--root <dir>', 'the project root (default: the nearest folder at or above this one with .izzy-ds/config.json, within the git work tree)')
    .exitOverride();
  registerAdopt(program);
  registerApply(program);
  registerAttest(program);
  registerBuild(program);
  registerCheck(program);
  registerDoctor(program);
  registerInit(program);
  registerMigrate(program);
  registerNotBuilt(program);
  registerRemove(program);
  registerSync(program);
  registerToolsCommand(program, deps.tools);
  registerTrust(program);
  registerUpdate(program);
  registerWeb(program);
  return program;
}
