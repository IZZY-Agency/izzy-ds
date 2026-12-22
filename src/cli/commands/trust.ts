// `izzy-ds trust` (spec §9.6, Plan 3 Task 17): marks this repository as trusted for the izzy-ds hook on this machine. It
// shows the snapshot the hook will hold the repository to (the config, the manifest's kit files and blocks, the installed
// package, its runtime dependencies, the native files and the cached executables) and what differs from the stored record,
// then asks in a terminal; only the exact answer `trust` records it, and only when the snapshot taken again after the answer
// is the one shown. Without a terminal it records nothing (exit 2), so an agent can't trust a repository by itself.
// A folder of more than 10 files is one line (its path, the number of files, their size) in the listing, and more than 10
// differences of one kind under one folder are one line (src/lifecycle/trust/group.ts); `--all` prints every one. What a
// launch starts stays on its own line. `--all` changes printing only: the snapshot recorded is the same.
// `--status` prints verifyTrust (0 trusted, 1 not; no terminal needed); `--revoke` removes the record (0), found by the real
// path of --root or else of the working folder, never through the config (2 when that folder lies in two trusted repositories).
// Exit codes: 0 trusted, revoked or trusted on --status; 1 the answer wasn't `trust`, the repository can't be trusted as it
// is or changed meanwhile, or --status finds it untrusted; 2 no terminal, a usage error, or any other error.
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { ConfigError, loadConfig } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { printedCli } from '../../lifecycle/package.js';
import { PlanError } from '../../lifecycle/plan/types.js';
import { groupByFolder, groupTrustReasons } from '../../lifecycle/trust/group.js';
import {
  TrustError,
  computeTrustSnapshot,
  kitChanged,
  recordTrust,
  revokeTarget,
  revokeTrustAt,
  trustDifferences,
  trustRecord,
  trustSnapshotView,
  verifyTrust,
  type TrustSnapshot, KIT_CHANGED } from '../../lifecycle/trust/store.js';
import { terminalConfirm } from './apply.js';
import { exitCodeTwo, line, planningTime, processIO, type CommandIO } from '../command-io.js';

export interface TrustDeps {
  isTTY: boolean; // default: stdin and stdout are both terminals
  prompt(question: string): Promise<string>; // default: a readline question on the terminal
}
export interface TrustCliOptions {
  status?: boolean;
  revoke?: boolean;
  all?: boolean; // every file and every difference on its own line, nothing grouped
  root?: string; // the global --root, as given: --revoke takes it as the exact folder whose record it removes
}

const QUESTION = 'Type trust to trust this repo: ';

// The root as the record names it (its real path), or as given when it can't be resolved.
const computeRealRoot = (root: string): Promise<string | null> => realpath(root).catch(() => null);

/** The default TrustDeps: apply's terminal question (terminalConfirm), so both ask the same way. */
export function terminalTrust(): TrustDeps {
  const t = terminalConfirm();
  return { isTTY: t.isTTY, prompt: (q) => t.confirm(q) };
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

/**
 * The size of a grouped folder's files as the snapshot read them (review 2 S1): a link counts its target's bytes, and a
 * size that can't be read is said, never counted as 0.
 */
export async function groupSizeText(files: readonly string[]): Promise<string> {
  let bytes = 0;
  let unread = 0;
  for (const f of files) {
    const size = await stat(f).then((st) => st.size, () => null);
    if (size === null) unread++;
    else bytes += size;
  }
  if (unread === 0) return sizeText(bytes);
  return `${sizeText(bytes)}, and ${unread === 1 ? "1 file's size" : `${unread} files' sizes`} can't be read`;
}

// `  <path> <digest>` per entry, or, unless `all`, `  <folder>/ <n> files, <size>` for a folder of more than 10 (an absent
// entry and what a launch starts stay on their own lines); `grouped` says whether any line was folded
async function entryLines(entries: [string, string | null][], fileOf: (k: string) => string, keep: ReadonlySet<string>, all: boolean): Promise<{ lines: string[]; grouped: boolean }> {
  const one = ([k, d]: [string, string | null]) => `  ${k} ${d ?? 'absent'}`;
  if (all) return { lines: entries.map(one), grouped: false };
  const lines: string[] = [];
  let grouped = false;
  for (const p of groupByFolder(entries, ([k]) => k, ([k, d]) => d === null || keep.has(k))) {
    if (!('folder' in p)) {
      lines.push(one(p.item));
      continue;
    }
    grouped = true;
    lines.push(`  ${p.folder} ${p.items.length} files, ${await groupSizeText(p.items.map(([k]) => fileOf(k)))}`);
  }
  return { lines, grouped };
}

async function snapshotLines(s: TrustSnapshot, starts: ReadonlySet<string>, all: boolean): Promise<{ lines: string[]; grouped: boolean }> {
  const out = [`izzy-ds trust: ${s.repo}`, `  izzy-ds ${s.kitVersion} at ${s.packagePath}`, `  package files ${s.packageDigest}`];
  for (const [k, d] of Object.entries(s.configDigests)) out.push(`  ${k} ${d ?? 'absent'}`);
  const native = await entryLines(Object.entries(s.native), (k) => path.join(s.packagePath, ...k.split('/')), new Set(), all);
  const executables = await entryLines(Object.entries(s.executables), (k) => k, starts, all);
  out.push(...native.lines, ...executables.lines);
  const absent = Object.values(s.resolutions).filter((d) => d === null).length;
  out.push(`  runtime dependencies: ${Object.keys(s.dependencies).length} installed, ${absent} not installed`);
  return { lines: out, grouped: native.grouped || executables.grouped };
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
  if (opts.all === true && opts.revoke === true) {
    io.err(line("izzy-ds trust: --all and --revoke can't be used together"));
    return 2;
  }
  const all = opts.all === true;
  const grouped = (reasons: readonly string[], starts?: readonly string[]) => (all ? { lines: [...reasons], grouped: false } : groupTrustReasons(reasons, new Set(starts)));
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
      const reasons = grouped(status.reasons, status.starts);
      for (const r of reasons.lines) io.out(line(`  ${r}`));
      const cli = await trustCli(root, io.root);
      if (reasons.grouped) io.out(line(`a folder of more than 10 of one kind is one line; ${cli} trust --status --all lists each`));
      if (status.kitChanged === true) io.out(line(KIT_CHANGED));
      io.out(line(`next: ask the developer to run ${cli} trust in a terminal`));
      return 1;
    }
    let shown: TrustSnapshot;
    let starts: string[];
    try {
      ({ snapshot: shown, starts } = await trustSnapshotView(root));
    } catch (e) {
      if (!(e instanceof TrustError)) throw e;
      io.err(line(`izzy-ds trust: ${(await computeRealRoot(root)) ?? root} can't be trusted as it is:`));
      for (const p of e.problems) io.err(line(`  ${p}`));
      return 1;
    }
    const listing = await snapshotLines(shown, new Set(starts), all);
    for (const l of listing.lines) io.out(line(l));
    let anyGrouped = listing.grouped;
    const record = await trustRecord(root, io.env);
    if (record === null) io.out(line('no trust record for this repository on this machine yet'));
    else {
      const changed = trustDifferences(record, shown);
      if (changed.length === 0) io.out(line(`trusted on ${record.trustedAt}; nothing has changed since`));
      else {
        io.out(line(`trusted on ${record.trustedAt}; since then:`));
        const since = grouped(changed, starts);
        for (const c of since.lines) io.out(line(`  ${c}`));
        anyGrouped ||= since.grouped;
        if (kitChanged(record, shown)) io.out(line(KIT_CHANGED));
      }
    }
    // the way to every line, the last thing before the question
    if (anyGrouped) io.out(line(`a folder of more than 10 files is one line; ${await trustCli(root, io.root)} trust --all lists every file`));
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
      // every difference, none grouped (review 2 S3): nothing was recorded, so no later run can list these again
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
    .option('--all', 'print every file and every difference on its own line, nothing grouped by folder')
    .exitOverride(exitCodeTwo)
    .action(async (opts: TrustCliOptions, command: Command) => {
      const { root } = command.optsWithGlobals() as { root?: string };
      const io = processIO(root);
      process.exitCode = await trustCommand({ ...opts, ...(root === undefined ? {} : { root }) }, io);
    });
}
