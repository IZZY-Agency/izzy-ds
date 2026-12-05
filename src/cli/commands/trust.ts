// `izzy-ds trust` (spec §9.6, Plan 3 Task 17): marks this repository as trusted for the izzy-ds hook on this machine. It
// shows the snapshot the hook will hold the repository to (the config, the manifest's kit files and blocks, the installed
// package, its runtime dependencies, the native files and the cached executables) and what differs from the stored record,
// then asks in a terminal; only the exact answer `trust` records it, and only when the snapshot taken again after the answer
// is the one shown. Without a terminal it records nothing (exit 2), so an agent can't trust a repository by itself.
// `--status` prints verifyTrust (0 trusted, 1 not; no terminal needed); `--revoke` removes the record (0), found by the real
// path of --root or else of the working folder, never through the config (2 when that folder lies in two trusted repositories).
// Exit codes: 0 trusted, revoked or trusted on --status; 1 the answer wasn't `trust`, the repository can't be trusted as it
// is or changed meanwhile, or --status finds it untrusted; 2 no terminal, a usage error, or any other error.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { ConfigError, loadConfig } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { printedCli } from '../../lifecycle/package.js';
import { PlanError } from '../../lifecycle/plan/types.js';
import {
  TrustError,
  computeTrustSnapshot,
  kitChanged,
  recordTrust,
  revokeTarget,
  revokeTrustAt,
  trustDifferences,
  trustRecord,
  verifyTrust,
  type TrustSnapshot,
} from '../../lifecycle/trust/store.js';
import { terminalConfirm } from './apply.js';
import { exitCodeTwo, line, planningTime, processIO, type CommandIO } from '../command-io.js';

export interface TrustDeps {
  isTTY: boolean; // default: stdin and stdout are both terminals
  prompt(question: string): Promise<string>; // default: a readline question on the terminal
}
export interface TrustCliOptions {
  status?: boolean;
  revoke?: boolean;
  root?: string; // the global --root, as given: --revoke takes it as the exact folder whose record it removes
}

const QUESTION = 'Type trust to trust this repo: ';
// Said on its own line when what changed includes the installed izzy-ds (kitChanged), before anything asks to re-trust.
const KIT_CHANGED =
  'The installed izzy-ds itself changed. Running trust again runs that changed copy, so first check where the change came from (the lockfile diff, or a reinstall).';

// The root as the record names it (its real path), or as given when it can't be resolved.
const computeRealRoot = (root: string): Promise<string | null> => realpath(root).catch(() => null);

/** The default TrustDeps: apply's terminal question (terminalConfirm), so both ask the same way. */
export function terminalTrust(): TrustDeps {
  const t = terminalConfirm();
  return { isTTY: t.isTTY, prompt: (q) => t.confirm(q) };
}

function snapshotLines(s: TrustSnapshot): string[] {
  const out = [`izzy-ds trust: ${s.repo}`, `  izzy-ds ${s.kitVersion} at ${s.packagePath}`, `  package files ${s.packageDigest}`];
  for (const [k, d] of Object.entries(s.configDigests)) out.push(`  ${k} ${d ?? 'absent'}`);
  for (const [k, d] of Object.entries(s.native)) out.push(`  ${k} ${d}`);
  for (const [k, d] of Object.entries(s.executables)) out.push(`  ${k} ${d ?? 'absent'}`);
  const absent = Object.values(s.resolutions).filter((d) => d === null).length;
  out.push(`  runtime dependencies: ${Object.keys(s.dependencies).length} installed, ${absent} not installed`);
  return out;
}

// The command that trusts the repository, as the reader runs it from where they are (printedCli).
async function trustCli(root: string, cwd: string): Promise<string> {
  const config = await loadConfig(root).catch(() => null);
  return printedCli(root, config?.packageDir ?? '.', undefined, cwd);
}

export async function trustCommand(opts: TrustCliOptions, io: CommandIO, deps: TrustDeps = terminalTrust()): Promise<0 | 1 | 2> {
  if (opts.status === true && opts.revoke === true) {
    io.err(line("izzy-ds trust: --status and --revoke can't be used together"));
    return 2;
  }
  try {
    if (opts.revoke === true) {
      // found by the folder's real path, never through the config: a checkout that lost its config can still be revoked
      const folder = opts.root === undefined ? io.root : path.resolve(io.root, opts.root);
      const { repo, ambiguous } = await revokeTarget(folder, opts.root !== undefined, io.env);
      if (ambiguous.length > 0) {
        io.err(line(`izzy-ds trust: ${folder} lies inside more than one trusted repository, so nothing was revoked; name the one with --root:`));
        for (const r of ambiguous) io.err(line(`  ${r}`));
        return 2;
      }
      if (repo === null || !(await revokeTrustAt(repo, io.env))) {
        io.out(line(`izzy-ds trust: ${(await computeRealRoot(folder)) ?? folder} has no trust record on this machine; nothing to revoke`));
        return 0;
      }
      io.out(line(`izzy-ds trust: revoked trust in ${repo} on this machine`));
      return 0;
    }
    // the question needs a terminal: without one, say so before the repository is looked at
    if (opts.status !== true && !deps.isTTY) {
      io.err(line('izzy-ds trust must be run by the developer in a terminal'));
      return 2;
    }
    const root = io.findRoot ? await io.findRoot() : io.root;
    if (opts.status === true) {
      const status = await verifyTrust(root, io.env);
      const shown = (await computeRealRoot(root)) ?? root;
      if (status.trusted) {
        io.out(line(`izzy-ds trust: ${shown} is trusted on this machine`));
        return 0;
      }
      io.out(line(`izzy-ds trust: ${shown} is not trusted:`));
      for (const r of status.reasons) io.out(line(`  ${r}`));
      if (status.kitChanged === true) io.out(line(KIT_CHANGED));
      io.out(line(`next: ask the developer to run ${await trustCli(root, io.root)} trust in a terminal`));
      return 1;
    }
    let shown: TrustSnapshot;
    try {
      shown = await computeTrustSnapshot(root);
    } catch (e) {
      if (!(e instanceof TrustError)) throw e;
      io.err(line(`izzy-ds trust: ${(await computeRealRoot(root)) ?? root} can't be trusted as it is:`));
      for (const p of e.problems) io.err(line(`  ${p}`));
      return 1;
    }
    for (const l of snapshotLines(shown)) io.out(line(l));
    const record = await trustRecord(root, io.env);
    if (record === null) io.out(line('no trust record for this repository on this machine yet'));
    else {
      const changed = trustDifferences(record, shown);
      if (changed.length === 0) io.out(line(`trusted on ${record.trustedAt}; nothing has changed since`));
      else {
        io.out(line(`trusted on ${record.trustedAt}; since then:`));
        for (const c of changed) io.out(line(`  ${c}`));
        if (kitChanged(record, shown)) io.out(line(KIT_CHANGED));
      }
    }
    const answer = await deps.prompt(QUESTION);
    if (answer !== 'trust') {
      io.err(line('izzy-ds trust: not trusted: the answer wasn\'t "trust"'));
      return 1;
    }
    // what is recorded is what the developer saw: a repository that changed while they answered is shown again first
    let now: TrustSnapshot | null = null;
    let problems: string[] = [];
    try {
      now = await computeTrustSnapshot(root);
    } catch (e) {
      if (!(e instanceof TrustError)) throw e;
      problems = e.problems;
    }
    const changed = now === null ? problems : trustDifferences(shown, now);
    if (changed.length > 0) {
      io.err(line('izzy-ds trust: the repository changed while you answered, so nothing was recorded; run it again to see the change:'));
      for (const c of changed) io.err(line(`  ${c}`));
      return 1;
    }
    const warning = await recordTrust(shown, planningTime(io), io.env);
    io.out(line(`izzy-ds trust: trusted ${shown.repo} on this machine`));
    if (warning !== null) io.err(line(`izzy-ds trust: warning: ${warning}`));
    return 0;
  } catch (e) {
    if (e instanceof PlanError || e instanceof ConfigError || e instanceof UnsafePathError || e instanceof TrustError) {
      io.err(line(`izzy-ds trust: ${e.message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('trust')
    .description('trust this repository for the izzy-ds hook on this machine (asks in a terminal; never run it for the developer)')
    .option('--status', 'say whether this repository is trusted here, and what changed since (no terminal needed)')
    .option('--revoke', "remove this repository's trust record on this machine")
    .exitOverride(exitCodeTwo)
    .action(async (opts: TrustCliOptions, command: Command) => {
      const { root } = command.optsWithGlobals() as { root?: string };
      const io = processIO(root);
      process.exitCode = await trustCommand({ ...opts, ...(root === undefined ? {} : { root }) }, io);
    });
}
