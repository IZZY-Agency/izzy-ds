// Codex review A4-4: `init --root <B>` started in another checkout A prints a handoff that reaches B: the plan and diff by
// their absolute paths and the apply behind a shell-quoted `cd <B> &&`, so following it from A never applies A's own
// pending plan.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';

function checkout(name: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-codex-d-root-')), name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "root-test", "version": "0.0.0" }\n'); // test input
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n'); // test input
  return root;
}

describe('init --root from another checkout (A4-4)', { timeout: 60_000 }, () => {
  it('names the planned project in every printed path and before the apply', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const a = checkout('A');
    expect(await initCommand({}, fakeIO(a, env), { adapters: [] })).toBe(0); // A has a pending plan of its own
    const b = checkout("B it's");
    const out = fakeIO(b, env);
    expect(await initCommand({}, out, { adapters: [], cwd: a })).toBe(0);
    const printed = out.stdout.join('');
    expect(printed).toContain(`Plan written to ${path.join(b, '.izzy-ds', 'plan.json')} (`);
    expect(printed).toContain(`Show ${path.join(b, '.izzy-ds', 'plan.diff')} to the developer`);
    const cd = /after approval run (cd .+ && )npx izzy-ds@\S+ apply\./.exec(printed);
    expect(cd).not.toBeNull();
    // the printed `cd` itself, run by a POSIX shell from A, lands in B
    expect(execFileSync('/bin/sh', ['-c', `${cd![1]}pwd -P`], { cwd: a, encoding: 'utf8' }).trim()).toBe(b);
  });

  it('prints no cd from the project root itself', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const b = checkout('B');
    const out = fakeIO(b, env);
    expect(await initCommand({}, out, { adapters: [], cwd: b })).toBe(0);
    expect(out.stdout.join('')).toMatch(/Plan written to \.izzy-ds\/plan\.json .*after approval run npx izzy-ds@\S+ apply\./);
  });
});
