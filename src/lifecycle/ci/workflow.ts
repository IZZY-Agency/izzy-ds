// The core CI workflow (Plan 3 Task 6): `izzy-ds check --core-only` once per pull request and nightly. The platform
// checks will run in the adapters' own workflows (Plans 4-6); `ciInstallSteps` is the seam they are to build their
// install steps with. No adapter calls it yet: renderCoreWorkflow is its only caller.
import { stringify } from 'yaml';
import type { PackageManager } from '../../core/seams.js';
import { isRepoPath } from '../../core/safe-fs.js';
import { ConfigError } from '../../core/config.js';
import type { ApplyStep } from '../plan/types.js';
import { PM_COMMANDS } from '../plan/run.js';
import { shellWord } from '../shell.js';
import { ACTION_PINS } from './pins.js';

export const CI_WORKFLOW_PATH = '.github/workflows/izzy-ds.yml';

// The renderer takes every packageDir Plan 0's config schema takes ("." or isRepoPath), more than the lifecycle commands
// do: init and sync (and every later lifecycle command) gate packageDir through detect.ts's safePackageDir first (letters,
// digits, `.`, `_` and `-` per segment), so from the CLI only those reach it, and the quoting below is defence in depth
// for a caller that skips the gate. packageDir lands in three places, each written for its reader: the `run:` line as one POSIX shell word, `working-directory` as a plain YAML string, and
// `cache-dependency-path` as an @actions/glob literal. Refused: `${{` (GitHub reads an expression there in all three and
// has no escape for it), and `secrets.` or `id-token` (the hygiene gate refuses any workflow whose text holds them).
function checkPackageDir(packageDir: string): void {
  if (packageDir !== '.' && !isRepoPath(packageDir)) {
    throw new ConfigError('packageDir', 'must be "." or a repo-relative POSIX directory (no "..", ".", or empty segment, no "\\", no control characters)');
  }
  if (packageDir.includes('${{')) {
    throw new ConfigError('packageDir', "can't hold `${{`: GitHub reads it as an expression in a workflow's run, working-directory and with values, and has no escape for it");
  }
  for (const word of ['secrets.', 'id-token']) {
    if (packageDir.includes(word)) throw new ConfigError('packageDir', `can't hold \`${word}\`: the CI hygiene rules (spec §9.6) refuse any workflow whose text holds it`);
  }
}

// The `run:` line's packageDir is one word for bash (the shell on GitHub's Linux and macOS runners): shell.ts's shellWord.

// setup-node v7.1.0 reads cache-dependency-path through @actions/glob 0.7.0, which trims the line, skips it after a
// leading `#`, negates it after a leading `!`, expands a leading `~` and reads `*`, `?` and `[...]` as globs. The escapes
// are that library's own (Pattern.globEscape); a leading `./` makes the first character literal.
function globLiteral(dir: string): string {
  const escaped = dir.replace(/(\[)(?=[^/]+\])/g, '[[]').replace(/\?/g, '[?]').replace(/\*/g, '[*]');
  return /^[\s#!~]/.test(escaped) ? `./${escaped}` : escaped;
}

// The steps that follow checkout: setup-node, `corepack enable` (pnpm and Yarn only), then the frozen install.
// npm caches through setup-node; pnpm and Yarn can't until they're installed, so those don't cache. Corepack installs
// the exact `packageManager` version the package declares.
export function ciInstallSteps(pm: PackageManager, packageDir = '.'): Record<string, unknown>[] {
  checkPackageDir(packageDir);
  const nested = packageDir !== '.';
  const withNode: Record<string, unknown> = { 'node-version': '24' };
  if (pm === 'npm') {
    withNode.cache = 'npm';
    if (nested) withNode['cache-dependency-path'] = `${globLiteral(packageDir)}/package-lock.json`;
  }
  const install: Record<string, unknown> = { run: PM_COMMANDS[pm].frozen.join(' ') };
  if (nested) install['working-directory'] = packageDir;
  return [{ uses: ACTION_PINS.setupNode.uses, with: withNode }, ...(pm === 'npm' ? [] : [{ run: 'corepack enable' }]), install];
}

export function renderCoreWorkflow(pm: PackageManager, packageDir = '.'): string {
  checkPackageDir(packageDir);
  const cli = shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`);
  const workflow = {
    name: 'izzy-ds',
    on: { pull_request: null, push: { branches: ['main'] }, schedule: [{ cron: '17 3 * * *' }] },
    permissions: { contents: 'read' },
    concurrency: { group: 'izzy-ds-${{ github.ref }}', 'cancel-in-progress': true },
    jobs: {
      core: {
        'runs-on': 'ubuntu-24.04',
        'timeout-minutes': 15,
        steps: [
          { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false, 'fetch-depth': 0 } },
          ...ciInstallSteps(pm, packageDir),
          {
            if: "github.event_name == 'pull_request'",
            run: `${cli} check --core-only --tier pr --stage freshness spec --base "$BASE_SHA"`,
            env: { BASE_SHA: '${{ github.event.pull_request.base.sha }}' },
          },
          { if: "github.event_name != 'pull_request'", run: `${cli} check --core-only --tier nightly --stage freshness spec` },
        ],
      },
    },
  };
  let text = stringify(workflow, { lineWidth: 0 });
  for (const pin of Object.values(ACTION_PINS)) text = text.replaceAll(`uses: ${pin.uses}\n`, `uses: ${pin.uses} # ${pin.tag}\n`);
  return text;
}

export function ciWorkflowStep(pm: PackageManager, packageDir = '.'): ApplyStep {
  return { kind: 'create', path: CI_WORKFLOW_PATH, contents: renderCoreWorkflow(pm, packageDir), owner: 'kit' };
}
