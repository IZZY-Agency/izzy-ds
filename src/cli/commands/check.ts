// `izzy-ds check` (spec §7.1, §7.5): one command for the agent hook, a laptop and CI. Every flag is validated before
// the config, git or the baseline is read, so a usage error never depends on the repo's state. Exit codes: the
// report's (0 pass, 1 blocking findings or gaps, 2 errors), and 2 for every usage, config, baseline or git error.
import type { Command } from 'commander';
import { BaselineError } from '../../check/baseline.js';
import { acceptedHex, acceptFinding, checkReason, CheckUsageError, pruneBaseline } from '../../check/baseline-ops.js';
import { TRUST_CACHE_ENV } from '../../check/cache.js';
import { escapeControls, formatHuman, keptUnjudged, shortId } from '../../check/format.js';
import { changedInWorkingTree, changedSince, GitError } from '../../check/git.js';
import { checkRun, type RunCheckExtras } from '../../check/run.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { printedCli, printedTexts } from '../../lifecycle/package.js';
import { isCI } from '../../core/env.js';
import { isRepoPath } from '../../core/safe-fs.js';
import type { RunCheckOptions } from '../../core/seams.js';
import type { Platform, Stage, Tier } from '../../core/types.js';
import { exitCodeTwo, processIO, type CommandIO } from '../command-io.js';

export interface CheckCliOptions {
  tier: string;
  stage?: string[];
  platform?: string[];
  coreOnly?: boolean;
  files?: string[];
  changed?: boolean;
  base?: string;
  json?: boolean;
  updateBaseline?: boolean;
  accept?: string;
  reason?: string;
}

const TIERS: readonly Tier[] = ['edit', 'pr', 'nightly'];
const STAGES: readonly Stage[] = ['freshness', 'spec', 'source', 'rendered'];
const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const isOneOf = <T extends string>(xs: readonly T[], v: string): v is T => (xs as readonly string[]).includes(v);

interface Validated {
  tier: Tier;
  stages?: Stage[];
  platforms?: Platform[];
}

/** Every usage rule, before anything is read. Throws CheckUsageError. */
function validate(opts: CheckCliOptions, env: NodeJS.ProcessEnv): Validated {
  const usage = (message: string) => new CheckUsageError(message);
  const { tier } = opts;
  if (!isOneOf(TIERS, tier)) throw usage(`unknown tier ${tier}; expected edit, pr or nightly`);
  for (const s of opts.stage ?? []) {
    if (!isOneOf(STAGES, s)) throw usage(`unknown stage ${s}; expected freshness, spec, source or rendered`);
  }
  for (const p of opts.platform ?? []) {
    if (!isOneOf(PLATFORMS, p)) throw usage(`unknown platform ${p}; expected web, ios or android`);
  }
  for (const f of opts.files ?? []) if (!isRepoPath(f)) throw usage(`--files takes repo-relative POSIX paths: ${f}`);
  if (opts.platform !== undefined && opts.coreOnly) throw usage("--platform and --core-only can't be used together");
  const scopes = [opts.files !== undefined, opts.changed === true, opts.base !== undefined].filter(Boolean).length;
  if (scopes > 1) throw usage('use only one of --files, --changed and --base');

  if (opts.accept !== undefined) {
    if (opts.reason === undefined) throw usage('--accept needs --reason "<who decided>: <why>"');
    const others: [string, boolean][] = [
      ['--stage', opts.stage !== undefined],
      ['--platform', opts.platform !== undefined],
      ['--core-only', opts.coreOnly === true],
      ['--files', opts.files !== undefined],
      ['--changed', opts.changed === true],
      ['--base', opts.base !== undefined],
      ['--json', opts.json === true],
      ['--update-baseline', opts.updateBaseline === true],
    ];
    const clash = others.find(([, used]) => used);
    if (clash) throw usage(`--accept can't be combined with ${clash[0]}`);
    checkReason(opts.reason);
    acceptedHex(opts.accept);
  } else if (opts.reason !== undefined) {
    throw usage('--reason is only used with --accept');
  }

  if (tier === 'edit') {
    if (opts.updateBaseline) throw usage("--update-baseline can't run in the edit tier: it checks too little to prune");
    if (opts.coreOnly) throw usage("--core-only can't run in the edit tier, which runs only the source stage");
    const other = opts.stage?.find((s) => s !== 'source');
    if (other !== undefined) throw usage(`the edit tier runs only the source stage, not ${other}`);
  }
  if (opts.changed && isCI(env)) throw usage('--changed is for local runs; use --base <ref> in CI');

  const out: Validated = { tier };
  if (opts.stage !== undefined) out.stages = [...new Set(opts.stage as Stage[])];
  if (opts.coreOnly) out.platforms = [];
  else if (opts.platform !== undefined) out.platforms = [...new Set(opts.platform as Platform[])];
  return out;
}

// A changed path git lists that can't be stored in the report is skipped with one line, and the run goes on. It is kept in
// `rejected`: a source stage that would check that file says so (issue #121).
async function scopeOf(opts: CheckCliOptions, io: CommandIO, root: string): Promise<Pick<RunCheckOptions, 'scope' | 'rejected'>> {
  const rejected: string[] = [];
  const onSkip = (p: string) => {
    rejected.push(p);
    io.err(`skipping ${escapeControls(JSON.stringify(p))}: not a repo-relative POSIX path\n`);
  };
  let files: string[];
  if (opts.files !== undefined) files = [...new Set(opts.files)];
  else if (opts.changed) files = await changedInWorkingTree(root, onSkip);
  else if (opts.base !== undefined) files = await changedSince(root, opts.base, onSkip);
  else return { scope: { all: true } };
  return { scope: { all: false, files, components: [] }, ...(rejected.length > 0 ? { rejected } : {}) };
}

// One line, whatever the message holds, with every terminal control in it escaped: error messages carry repo text
// (config and baseline keys, git's stderr, rules from the last report).
const oneLine = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, ' ');
const line = (s: string): string => `${escapeControls(oneLine(s))}\n`;

// JSON.stringify escapes C0 controls but leaves DEL, the C1 controls (CSI is U+009B), the bidi controls and U+2028/2029
// literal, and a terminal acts on them. Outside strings JSON output is ASCII punctuation, digits, letters and
// whitespace, so each can only sit inside a string, where `\uXXXX` parses back to the same character.
const JSON_UNSAFE = /[\u007F-\u009F\p{Bidi_Control}\u2028\u2029]/gu;
const safeJson = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(JSON_UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// printedTexts for the package folder the run validated (PR #37 review G04: not one read again after the run). A run
// with no config (`null`, runCheck reports why) produced no finding that names izzy-ds (every such text is made from the
// config), so there is nothing to rewrite.
async function readerTexts(root: string, packageDir: string | null, cwd: string): Promise<(s: string) => string> {
  return packageDir === null ? (s) => s : printedTexts(root, packageDir, undefined, cwd);
}

export async function checkCommand(opts: CheckCliOptions, io: CommandIO, extras: RunCheckExtras = {}): Promise<0 | 1 | 2> {
  try {
    const { tier, stages, platforms } = validate(opts, io.env);
    // found only once every flag is valid: a usage error never depends on where the command runs
    const root = io.findRoot === undefined ? io.root : await io.findRoot();
    if (opts.accept !== undefined) {
      // a refusal is printed only: printedCli's form for the reader's folder, worked out only when one names it
      const printed = async () => printedCli(root, (await loadConfig(root)).packageDir, undefined, io.root);
      const { entry, note } = await acceptFinding(root, opts.accept, opts.reason!, io.today(), printed);
      io.out(line(`baseline: accepted ${shortId(entry.id)} ${entry.identity.rule}${note === undefined ? '' : `; ${note}`}`));
      return 0;
    }
    const runOpts: RunCheckOptions = { root, tier, ...(await scopeOf(opts, io, root)) };
    if (stages !== undefined) runOpts.stages = stages;
    if (platforms !== undefined) runOpts.platforms = platforms;
    // io.env everywhere: runCheck's CI detection reads the same environment as --changed's.
    const { report, packageDir } = await checkRun(runOpts, { ...extras, env: io.env });
    // --json prints the report as stored (cliCommand's form, no checkout path); the human report is for the reader's
    // terminal, so each stored izzy-ds command is rewritten there, as apply prints its next steps (printedTexts)
    io.out(opts.json ? `${safeJson(report)}\n` : formatHuman(report, { platforms, text: await readerTexts(root, packageDir, io.root) }));
    if (opts.updateBaseline) {
      // a run with errors prunes nothing: what it couldn't check proves nothing fixed
      let said = 'baseline: not updated — the run had errors\n';
      if (report.evaluation.exitCode !== 2) {
        const { removed, unjudged } = await pruneBaseline(root, report);
        const kept = keptUnjudged(unjudged);
        said = `baseline: removed ${removed.length}\n${kept === '' ? '' : line(kept)}`;
      }
      if (opts.json) io.err(said);
      else io.out(said);
    }
    return report.evaluation.exitCode;
  } catch (err) {
    if (err instanceof ConfigError) {
      // a file-level error (the config isn't there) is its message alone; a field's is `config error at <field>: …`
      if (err.field === FILE_FIELD) {
        io.err(line(err.message));
        return 2;
      }
      // ConfigError's message is '<field>: <message>'
      const prefix = `${err.field}: `;
      const message = err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
      io.err(line(`config error at ${err.field}: ${message}`));
      return 2;
    }
    if (err instanceof BaselineError) {
      io.err(line(`baseline error at ${err.field}: ${err.message}`));
      return 2;
    }
    if (err instanceof GitError || err instanceof CheckUsageError) {
      io.err(line(err.message));
      return 2;
    }
    throw err;
  }
}

export function register(program: Command): void {
  program
    .command('check')
    .description('check tokens, specs, source and rendered components against the design system')
    .option('--tier <tier>', 'edit, pr or nightly', 'pr')
    .option('--stage <stages...>', 'only these stages: freshness, spec, source, rendered')
    .option('--platform <platforms...>', 'only these platforms (web, ios, android); core stages still run')
    .option('--core-only', 'core checks only, no platform')
    .option('--files <paths...>', 'scope: these repo-relative files')
    .option('--changed', 'scope: files changed in the working tree (local runs only)')
    .option('--base <ref>', 'scope: files changed since the merge base with <ref> (CI)')
    .option('--json', 'print the report as JSON')
    .option('--update-baseline', 'remove baseline entries this run shows were fixed')
    .option('--accept <id>', 'add the finding with this id (at least 8 hex characters) from the last run to the baseline')
    .option('--reason <text>', 'why it is accepted: "<who decided>: <why>"')
    .addHelpText(
      'after',
      [
        '',
        'Environment:',
        `  ${TRUST_CACHE_ENV}=1  in CI, reuse the rendered results of a restored`,
        '                         .izzy-ds/cache/ (CI otherwise renders again); set it',
        '                         only when untrusted PRs cannot write the restored cache',
      ].join('\n'),
    )
    .exitOverride(exitCodeTwo)
    .action(async (opts: CheckCliOptions, command: Command) => {
      process.exitCode = await checkCommand(opts, processIO((command.optsWithGlobals() as { root?: string }).root));
    });
}
