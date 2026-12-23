// Codex review A4-4 (A1-9, A2-11; cross items a/7, b/1, d/A4-4): `init --root <B>` started in another checkout A prints a
// handoff that reaches B: the plan and diff by their absolute paths and the apply as `<izzy-ds> --root <B> apply`, the one
// form every printed command takes when the shell is in another folder than the project root (apply.ts's ways out too).
// Followed from A it applies B's plan, never A's own pending one. Every checkout, plan and file is a test input.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { fakeRunner } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

function checkout(name: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-codex-d-root-')), name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "root-test", "version": "0.0.0" }\n'); // test input
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n'); // test input
  return root;
}
// the words a POSIX shell makes of a printed command line
const words = (line: string, cwd: string) => execFileSync('/bin/sh', ['-c', `for w in ${line}; do printf '%s\\n' "$w"; done`], { cwd, encoding: 'utf8' }).trimEnd().split('\n');

describe('init --root from another checkout (A4-4)', { timeout: limit(60_000) }, () => {
  it.skipIf(process.platform === 'win32')('names the planned project in every printed path and in the apply, which, followed from A, applies B', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const a = checkout('A');
    expect(await initCommand({}, fakeIO(a, env), { adapters: [] })).toBe(0); // A has a pending plan of its own
    const aPlan = (await readPlan(a)).digest;
    const b = checkout("B it's");
    const out = fakeIO(b, env);
    expect(await initCommand({}, out, { adapters: [], cwd: a })).toBe(0);
    const printed = out.stdout.join('');
    expect(printed).toContain(`Plan written to ${path.join(b, '.izzy-ds', 'plan.json')} (`);
    expect(printed).toContain(`Show ${path.join(b, '.izzy-ds', 'plan.diff')} to the developer`);
    // Codex re-check 3 S1-8, S3-10: the apply is a line of its own, followed exactly as printed (nothing after it)
    const line = /^next: (npx --prefix=\/ izzy-ds@\S+ --root .+ apply --plan \S+)$/m.exec(printed)?.[1];
    expect(line, printed).toBeDefined();
    const argv = words(line!, a);
    expect(argv.slice(0, 3)).toEqual(['npx', '--prefix=/', expect.stringMatching(/^izzy-ds@/)]);
    expect(argv.slice(3)).toEqual(['--root', b, 'apply', '--plan', (await readPlan(b)).digest]);
    // followed from A as the CLI runs it (the global --root, then apply's options)
    const io = { ...fakeIO(a, env), findRoot: () => projectRoot(a, argv[4]) };
    const run = fakeRunner();
    expect(await applyCommand({ yes: true, plan: argv[7]! }, io, { confirm: { isTTY: false, confirm: async () => '' }, runner: run.runner })).toBe(0);
    expect(fs.existsSync(path.join(b, '.izzy-ds', 'config.json')) || fs.existsSync(path.join(b, 'AGENTS.md'))).toBe(true);
    expect((await readPlan(a)).digest).toBe(aPlan); // A's own plan is untouched
  });

  // Codex re-check 4 T3-10 (ruling): the npx fallback names the root from the project root too (the neutral form)
  it('prints the neutral form, naming the root, from the project root itself', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const b = checkout('B');
    const out = fakeIO(b, env);
    expect(await initCommand({}, out, { adapters: [], cwd: b })).toBe(0);
    expect(out.stdout.join('')).toMatch(/Plan written to \.izzy-ds\/plan\.json .*after approval run the apply below\nnext: npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --plan '?sha256:[0-9a-f]{64}'?\n/);
    expect(out.stdout.join('')).toContain(`\nnext: ${cliAt(b)} apply --plan `);
  });
});
