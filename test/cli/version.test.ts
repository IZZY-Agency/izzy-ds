import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import pkg from '../../package.json' with { type: 'json' };

describe('cli', () => {
  it('prints the package version', async () => {
    let out = '';
    const program = buildProgram().configureOutput({ writeOut: (s) => (out += s) });
    await expect(program.parseAsync(['node', 'izzy-ds', '--version'])).rejects.toMatchObject({ code: 'commander.version', exitCode: 0 });
    expect(out.trim()).toBe(pkg.version);
  });
});
