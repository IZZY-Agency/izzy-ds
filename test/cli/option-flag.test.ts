// Issue #143: `--option <platform>.<key>=<value>`, any number of times, on `init --scaffold` and on the adopt phases
// that create the config (--import, --home); every other form of either command refuses it. The repositories are made
// here and hold only test inputs.
import { afterEach, describe, expect, it } from 'vitest';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { buildProgram } from '../../src/cli/program.js';
import { fakeIO, makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});
async function repo(): Promise<string> {
  const root = await makeRepo({ 'README.md': '# test input\n' });
  roots.push(root);
  return root;
}
const FORM = '--option "android" is not <platform>.<key>=<value> (for example --option android.module=:app); the platform and the key are split at the first "." and the first "="';
const SETUP = { role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA' };

describe('the --option flag', () => {
  it('is repeatable: commander collects every one, in order', async () => {
    for (const name of ['init', 'adopt']) {
      const program = buildProgram();
      const cmd = program.commands.find((c) => c.name() === name)!;
      cmd.action(() => {}); // only the parse is under test
      await program.parseAsync(['node', 'izzy-ds', name, '--option', 'android.module=:app', '--option', 'ios.appTarget=My App']);
      expect(cmd.opts().option).toEqual(['android.module=:app', 'ios.appTarget=My App']);
    }
  });

  it("is in each command's help", () => {
    const help = (name: string) => buildProgram().commands.find((c) => c.name() === name)!.options.find((o) => o.long === '--option')!;
    expect(help('init').flags).toBe('--option <platform.key=value>');
    expect(help('init').description).toBe(
      'with --scaffold, any number of times: a platform option written into the config the setup creates (for example android.module=:app or ios.appTarget=MyApp); on a re-run it must agree with the config',
    );
    expect(help('adopt').description).toBe(
      'with --import or --home, any number of times: a platform option written into the config the setup creates (for example android.module=:app or ios.appTarget=MyApp); on a re-run it must agree with the config',
    );
  });

  it('reaches the setup of init --scaffold and of adopt --import and --home', async () => {
    const root = await repo();
    const init = fakeIO(root);
    expect(await initCommand({ scaffold: true, ...SETUP, option: ['android'] }, init, { adapters: [] })).toBe(2);
    expect(init.stderr.join('')).toBe(`izzy-ds init: ${FORM}\n`);
    for (const phase of [{ import: true, role: 'both' }, { home: 'vendor/home#v1' }]) {
      const io = fakeIO(root);
      expect(await adoptCommand({ ...phase, locales: 'en', sourceLocale: 'en', a11y: 'AA', option: ['android'] }, io, { adapters: [] })).toBe(2);
      expect(io.stderr.join('')).toBe(`izzy-ds adopt: ${FORM}\n`);
    }
  });

  it('is refused by every other form of init and adopt', async () => {
    const root = await repo();
    const init = fakeIO(root);
    expect(await initCommand({ option: ['android.module=:app'] }, init, { adapters: [] })).toBe(2);
    expect(init.stderr.join('')).toBe('izzy-ds init: --option goes with --scaffold\n');
    // review codex-1 #1: the approval page takes no option either, refused before it renders anything
    const page = fakeIO(root);
    expect(await initCommand({ page: true, option: ['android.module=:app'] }, page, { adapters: [] })).toBe(2);
    expect(page.stderr.join('')).toBe('izzy-ds init: --option goes with --scaffold\n');
    const wire = fakeIO(root);
    expect(await adoptCommand({ wire: true, option: ['android.module=:app'] }, wire, { adapters: [] })).toBe(2);
    expect(wire.stderr.join('')).toBe('izzy-ds adopt: --option goes with --import or --home, not --wire\n');
  });
});
