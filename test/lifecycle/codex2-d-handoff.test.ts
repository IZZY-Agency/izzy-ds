// Codex re-check of PR #21, group d: every command init, sync and apply print is followed as printed, from where it was
// printed, and must act on the project it was planned for and on the plan the developer reviewed.
// - R2-7, R3-4: apply's consent refusal, `--root ../B apply` from A, names B; followed from A it never applies A's plan.
// - R4-1: the printed apply names the reviewed plan's digest; a plan written after the review is refused.
// - R1-9, R3-10, R4-3: apply's next steps, run from A, reach B, with the install that apply made.
// - R4-2: an unconfigured folder below a configured one is named with --root even from inside it.
// - R3-9: the local launcher is named only when it is executable and runs the declared bin.
// Every checkout, plan, install and file is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { kitVersion, launcherRuns } from '../../src/lifecycle/package.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { printedExe, printedWord } from '../../src/lifecycle/shell.js';
import { runChild } from '../helpers/child.js';
import { stepLog } from '../helpers/steps.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { draft, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { CMD_SHIM, installKit } from './helpers/install-kit.js';
import { runPrinted } from './helpers/printed-shell.js';
import { limit } from '../helpers/limits.js';

const posix = process.platform !== 'win32';
const noTTY = { isTTY: false, confirm: async () => '' };
// the words a POSIX shell makes of a printed command line
const words = (line: string, cwd: string) => runChild('the words of the printed line', '/bin/sh', ['-c', `for w in ${line}; do printf '%s\\n' "$w"; done`], { cwd }).trimEnd().split('\n');
const flag = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
function checkout(name: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-codex2-d-')), name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "root-test", "version": "0.0.0" }\n');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n');
  return root;
}
// a plan whose AGENTS.md block apply asks about (marked), so a run without a terminal refuses it with a retry
const marked = (text: string): ApplyStep => ({ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: `${text}\n`, confirm: 'needs-confirmation' });

describe.skipIf(!posix)('the consent refusal from another checkout (R2-7, R3-4)', { timeout: limit(60_000) }, () => {
  it('names B with --root; followed from A it applies B and leaves A pending', async () => {
    const a: Fixture = await makeFixture();
    const b: Fixture = { ...(await makeFixture()), env: a.env };
    const aPlan = await planned(a, draft('init', [marked('A text (test input)')]));
    await planned(b, draft('init', [marked('B text (test input)')]));
    const A = fs.realpathSync.native(a.root);
    const B = fs.realpathSync.native(b.root);
    const io = { ...fakeIO(A, a.env), findRoot: () => projectRoot(A, B) };
    expect(await applyCommand({}, io, { confirm: noTTY })).toBe(2);
    const message = io.stderr.join('');
    const retry = /(\S+ --root .+ apply --yes(?: --plan \S+)?)/.exec(message)?.[1];
    expect(retry, message).toBeDefined();
    const argv = words(retry!, A);
    expect(flag(argv, '--root')).toBe(B);
    // followed from A as the CLI runs it: the global --root, then apply's options
    const plan = flag(argv, '--plan');
    const again = { ...fakeIO(A, a.env), findRoot: () => projectRoot(A, flag(argv, '--root')) };
    expect(await applyCommand({ yes: true, ...(plan === undefined ? {} : { plan }) }, again, { confirm: noTTY, runner: fakeRunner().runner })).toBe(0);
    expect(fs.readFileSync(path.join(B, 'AGENTS.md'), 'utf8')).toContain('B text');
    expect(fs.existsSync(path.join(A, 'AGENTS.md'))).toBe(false);
    expect((await readPlan(A)).digest).toBe(aPlan.digest); // A's own plan is still the pending one
  });
});

describe('the printed apply names the reviewed plan (R4-1)', { timeout: limit(60_000) }, () => {
  it("refuses a plan another planning run wrote after the review, and applies the reviewed one by its printed command", async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const b = checkout('B');
    const first = fakeIO(b, env);
    expect(await initCommand({}, first, { adapters: [] })).toBe(0);
    const reviewed = (await readPlan(b)).digest;
    expect(first.stdout.join('')).toContain(`apply --plan ${printedWord(reviewed)}\n`);
    // a second planning run replaces the pair (here init again: a new createdAt, so a new digest)
    expect(await initCommand({}, fakeIO(b, env), { adapters: [] })).toBe(0);
    const now = (await readPlan(b)).digest;
    expect(now).not.toBe(reviewed);
    const io = fakeIO(b, env);
    expect(await applyCommand({ yes: true, plan: reviewed }, io, { confirm: noTTY, runner: fakeRunner().runner })).toBe(2);
    expect(io.stderr.join('')).toContain(`is now plan ${now}, not the plan ${reviewed} this command names`);
    expect(io.stderr.join('')).toContain(`apply --plan ${printedWord(now)}`);
    expect(fs.existsSync(path.join(b, '.izzy-ds', 'config.json'))).toBe(false); // nothing was applied
    expect(fs.existsSync(path.join(b, 'AGENTS.md'))).toBe(false);
    // a malformed digest is a usage error, before anything is read
    expect(await applyCommand({ yes: true, plan: 'latest' }, fakeIO(b, env), { confirm: noTTY })).toBe(2);
    // the bare hex is the same plan
    expect(await applyCommand({ yes: true, plan: now.slice('sha256:'.length) }, fakeIO(b, env), { confirm: noTTY, runner: fakeRunner().runner })).toBe(0);
  });
});

describe("apply's next steps from another checkout (R1-9, R3-10, R4-3)", { timeout: 60_000 }, () => {
  it('names B and the install apply made; a next step followed from A runs B’s izzy-ds on B', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const step = stepLog();
    const a = checkout('A');
    step('init of A');
    expect(await initCommand({}, fakeIO(a, env), { adapters: [] })).toBe(0); // A has a pending plan of its own
    const b = checkout("B it's");
    const planning = fakeIO(b, env);
    step('init of B from A');
    expect(await initCommand({}, planning, { adapters: [], cwd: a })).toBe(0);
    const digest = (await readPlan(b)).digest;
    // the install the wire plan's npm step makes (the fake runner runs nothing)
    const run = fakeRunner((argv) => {
      if (argv[0] === 'npm') installKit(b, kitVersion());
      return 0;
    });
    const io = { ...fakeIO(a, env), findRoot: () => projectRoot(a, b) };
    step('apply of B from A');
    expect(await applyCommand({ yes: true, plan: digest }, io, { confirm: noTTY, runner: run.runner })).toBe(0);
    const out = io.stdout.join('');
    const launcher = path.join(b, 'node_modules', '.bin', posix ? 'izzy-ds' : 'izzy-ds.cmd');
    const cli = `${printedExe(launcher)} --root ${printedWord(b)}`;
    expect(out).toContain(`${cli} init --page`);
    expect(out).not.toContain('./node_modules/.bin/izzy-ds');
    const next = out.split('\n').find((l) => l.includes(`${cli} init --page`))!;
    const command = next.slice(next.indexOf(cli), next.indexOf(' init --page') + ' init --page'.length);
    step('the printed next step, run from A');
    expect(runPrinted(command, a)).toBe(`ran --root ${b} init --page\n`);
  });
});

describe('an unconfigured folder below a configured project (R4-2)', { timeout: limit(60_000) }, () => {
  it('init names its root from inside it, so the printed apply never walks up to the ancestor', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const top = checkout('top');
    fs.mkdirSync(path.join(top, '.izzy-ds'));
    fs.writeFileSync(path.join(top, '.izzy-ds', 'config.json'), '{}\n'); // test input: a configured ancestor
    const child = path.join(top, 'child');
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(child, 'package.json'), '{ "name": "child-test", "version": "0.0.0" }\n');
    fs.writeFileSync(path.join(child, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n');
    const out = fakeIO(child, env);
    expect(await initCommand({}, out, { adapters: [], cwd: child })).toBe(0);
    const printed = out.stdout.join('');
    expect(printed).toContain(`--root ${printedWord(child)} apply --plan`);
    // what the bare command would have done: apply's walk from the child finds the ancestor
    expect(await projectRoot(child, undefined)).toBe(top);
  });
});

describe.skipIf(!posix)('the local launcher (R3-9)', () => {
  it('is named only when it is executable and links to, or wraps, the declared bin', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-launcher-'));
    installKit(root, '0.1.0');
    expect(await launcherRuns(root, '.')).toBe(true);
    const script = path.join(root, 'node_modules', 'izzy-ds', 'dist', 'cli', 'index.js');
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.chmodSync(script, 0o644); // a copied install that lost the execute bit
    expect(await launcherRuns(root, '.')).toBe(false);
    fs.chmodSync(script, 0o755);
    // a stale launcher: a link to another executable file
    const other = path.join(root, 'node_modules', 'old', 'cli.js');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, '#!/usr/bin/env node\n', { mode: 0o755 });
    fs.rmSync(bin);
    fs.symlinkSync('../old/cli.js', bin);
    expect(await launcherRuns(root, '.')).toBe(false);
    // pnpm's wrapper script names the bin: it runs; a wrapper for something else doesn't, nor one without the execute bit
    fs.rmSync(bin);
    fs.writeFileSync(bin, '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n', { mode: 0o755 });
    expect(await launcherRuns(root, '.')).toBe(true);
    fs.chmodSync(bin, 0o644);
    expect(await launcherRuns(root, '.')).toBe(false);
    fs.writeFileSync(bin, '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../old/cli.js" "$@"\n', { mode: 0o755 });
    fs.chmodSync(bin, 0o755);
    expect(await launcherRuns(root, '.')).toBe(false);
  });
  it("on Windows, takes npm's cmd-shim for the bin and nothing else", async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-launcher-'));
    installKit(root, '0.1.0');
    const cmd = path.join(root, 'node_modules', '.bin', 'izzy-ds.cmd');
    fs.writeFileSync(cmd, CMD_SHIM);
    expect(await launcherRuns(root, '.', 'win32')).toBe(true);
    fs.writeFileSync(cmd, '@ECHO off\r\n');
    expect(await launcherRuns(root, '.', 'win32')).toBe(false);
  });
});
