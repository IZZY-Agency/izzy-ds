import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadCompat, type Compat } from '../../src/core/compat.js';
import type { PackageManager } from '../../src/core/seams.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { OwnershipError } from '../../src/lifecycle/plan/ownership.js';
import { PM_COMMANDS, assertRunAllowed } from '../../src/lifecycle/plan/run.js';
import type { PlanDraft } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// The tool versions come from the package's own compat.json (impeccable 4.7.0, stylelint 17.16.0); every argv, package
// dir and draft below is a test input.
let compat: Compat;
beforeEach(async () => {
  compat = await loadCompat();
});

function refused(argv: string[], pm: PackageManager | null, packageDir = '.'): OwnershipError {
  let caught: unknown;
  try {
    assertRunAllowed(argv, compat, pm, packageDir);
  } catch (e) {
    caught = e;
  }
  expect(caught, JSON.stringify(argv)).toBeInstanceOf(OwnershipError);
  expect((caught as OwnershipError).rule).toBe('run-allowlist');
  return caught as OwnershipError;
}

describe('PM_COMMANDS', () => {
  it('is the table of install and frozen-install commands per package manager', () => {
    expect(PM_COMMANDS).toEqual({
      npm: { install: ['npm', 'install'], frozen: ['npm', 'ci'], dirFlag: '--prefix' },
      pnpm: { install: ['pnpm', 'install'], frozen: ['pnpm', 'install', '--frozen-lockfile'], dirFlag: '--dir' },
      'yarn-classic': { install: ['yarn', 'install'], frozen: ['yarn', 'install', '--frozen-lockfile'], dirFlag: '--cwd' },
      'yarn-berry': { install: ['yarn', 'install'], frozen: ['yarn', 'install', '--immutable'], dirFlag: '--cwd' },
    });
  });

  it('cannot be changed at run time, since the allowlist is built from it', () => {
    expect(() => (PM_COMMANDS.npm.install as string[]).push('--ignore-scripts')).toThrow();
    expect(() => {
      (PM_COMMANDS as Record<string, unknown>).npm = { install: ['sh'] };
    }).toThrow();
    expect(PM_COMMANDS.npm.install).toEqual(['npm', 'install']);
  });
});

describe('assertRunAllowed', () => {
  // Codex re-check R4-5 (cross item c/1): the deletions a build may make are named in its plan, kit-authored tokens-dist/ paths only
  it('allows --only-delete=<p>,<p> naming kit-authored tokens-dist/ paths, and nothing else after build', () => {
    const no = (argv: string[]) => expect(() => assertRunAllowed(argv, compat, null, '.'), JSON.stringify(argv)).toThrow(/may not run izzy-ds build/);
    no(['izzy-ds', 'build', '--only-delete']);
    no(['izzy-ds', 'build', '--only-delete', 'tokens-dist/a.css']);
    no(['izzy-ds', 'build', '--only-delete=src/app.css']);
    no(['izzy-ds', 'build', '--only-delete=tokens-dist']);
    no(['izzy-ds', 'build', '--only-delete=tokens-dist/../src/app.css']);
    no(['izzy-ds', 'build', '--only-delete=tokens-dist/a.css,tokens-dist/a.css']);
    no(['izzy-ds', 'build', '--only-delete=tokens-dist/a.css,']);
    no(['izzy-ds', 'build', '--only-delete=tokens-dist/nul.css']);
    no(['izzy-ds', 'build', '--only-delete=', '--x']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-delete=']);
  });

  // Codex re-check 4 T3-6, T4-2 (a/cross §1): the destinations outside tokens-dist/ a build may write are named in its plan
  it('allows --only-write=<p>,<p> naming repo paths outside tokens-dist/ after --only-delete=, and nothing else', () => {
    const ok = (argv: string[]) => expect(() => assertRunAllowed(argv, compat, null, '.'), JSON.stringify(argv)).not.toThrow();
    const no = (argv: string[]) => expect(() => assertRunAllowed(argv, compat, null, '.'), JSON.stringify(argv)).toThrow(/may not run izzy-ds build/);
    ok(['izzy-ds', 'build', '--only-delete=', '--only-write=']);
    ok(['izzy-ds', 'build', '--only-delete=tokens-dist/a.css', '--only-write=docs/CODEOWNERS,DESIGN.md,.impeccable/design.json']);
    no(['izzy-ds', 'build', '--only-write=docs/CODEOWNERS']);
    no(['izzy-ds', 'build', '--only-write=docs/CODEOWNERS', '--only-delete=']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=tokens-dist/a.css']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=../x']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=/etc/x']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=DESIGN.md,DESIGN.md']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=DESIGN.md,']);
    no(['izzy-ds', 'build', '--only-delete=src/a.css', '--only-write=DESIGN.md']);
    no(['izzy-ds', 'build', '--only-delete=', '--only-write=DESIGN.md', '--x']);
    const e = refused(['izzy-ds', 'build', '--only-delete=', '--only-write=tokens-dist/a.css'], null);
    expect(e.message).toContain('--only-write names repo paths outside tokens-dist/, each once, not "tokens-dist/a.css"');
  });


  it('allows each form for its package manager and package dir', () => {
    const ok = (argv: string[], pm: PackageManager | null, packageDir = '.') => expect(() => assertRunAllowed(argv, compat, pm, packageDir), JSON.stringify(argv)).not.toThrow();
    ok(['npm', 'install'], 'npm');
    ok(['npm', '--prefix', '.', 'install'], 'npm');
    ok(['npm', '--prefix', 'web', 'install'], 'npm', 'web');
    ok(['pnpm', 'install'], 'pnpm');
    ok(['yarn', 'install'], 'yarn-classic');
    ok(['yarn', '--cwd', 'apps/site', 'install'], 'yarn-berry', 'apps/site');
    ok(['izzy-ds', 'build'], null);
    ok(['izzy-ds', 'build', '--only-delete='], null);
    ok(['izzy-ds', 'build', '--only-delete=tokens-dist/css/aliases.css,tokens-dist/fixture/fixture-c-light.css'], null);
    ok(['izzy-ds', 'tools', 'fetch', 'android'], null);
    ok(['izzy-ds', 'tools', 'fetch', 'android', '--all'], 'npm');
    ok(['izzy-ds', 'tools', 'fetch', 'ios', '--root', 'apps/ios', '--all'], null);
    ok(['swift', 'package', '--package-path', '.izzy-ds/ios/tools', 'resolve'], null);
    ok(['xcodebuild', '-resolvePackageDependencies', '-project', 'ios/App.xcodeproj'], null);
    ok(['xcodebuild', '-resolvePackageDependencies', '-workspace', 'ios/App.xcworkspace', '-scheme', 'App'], null); // review L04
    ok(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude', '--scope=project'], 'pnpm');
    ok(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude,codex,cursor', '--scope=project'], 'npm');
  });

  // PR #29 review F01: the exact dev add of compat tools was allowed while Plan 4's web install emitted it; no planner
  // emits it now (the tools are a planned package.json edit, then the install), so each form, at the compat versions
  // the allowlist used to accept, is refused with the allowlist's message.
  it('refuses the package-manager add forms it accepted before, at compat versions', () => {
    const no = (argv: string[], pm: PackageManager, packageDir: string, install: string) => {
      const e = refused(argv, pm, packageDir);
      expect(e.message, JSON.stringify(argv)).toContain(`runs only ${install}`);
    };
    no(['npm', '--prefix', 'site', 'install', '--save-dev', '--save-exact', 'stylelint@17.16.0'], 'npm', 'site', 'npm install');
    no(['pnpm', '--dir', 'site', 'add', '--save-dev', '--save-exact', 'stylelint@17.16.0'], 'pnpm', 'site', 'pnpm install');
    no(['yarn', '--cwd', 'site', 'add', '--dev', '--exact', 'stylelint@17.16.0'], 'yarn-berry', 'site', 'yarn install');
    no(['yarn', 'add', '--dev', '--exact', 'stylelint@17.16.0'], 'yarn-classic', '.', 'yarn install');
    no(['npm', 'install', '--save-dev', '--save-exact', 'stylelint@17.16.0', '@axe-core/playwright@4.14.0'], 'npm', '.', 'npm install');
  });

  it('refuses anything else with rule run-allowlist', () => {
    refused(['npx', 'impeccable@4.6.0', 'install', '-y', '--providers=claude', '--scope=project'], 'npm');
    refused(['sh', '-c', 'x'], 'npm');
    refused(['npm', 'install', '--foo'], 'npm');
    refused(['npm', 'install', '--save-dev', '--save-exact', 'stylelint@^17.16.0'], 'npm');
    refused(['npm', '--prefix', '../x', 'install'], 'npm');
    refused(['npm', '--prefix', '../x', 'install'], 'npm', '../x');
    refused(['npm', 'install', '--save-dev', '--save-exact', `izzy-ds@${kitVersion()}`], 'npm');
    refused(['npm', '--prefix', 'site', 'install', '--save-dev', '--save-exact', 'stylelint@17.16.0'], 'npm', 'web');
    refused(['npm', 'install', '--save-dev', '--save-exact', 'stylelint@17.16.0'], 'npm', 'web');
    refused(['pnpm', '--dir', 'site', 'add', '--save-dev', '--save-exact', 'stylelint@17.16.0'], 'npm', 'site');
    refused(['pnpm', 'install'], 'npm');
    refused(['npm', 'install'], null);
    refused(['npm', 'install', '--prefix', 'web'], 'npm', 'web'); // the dir pair goes right after the binary
    refused(['npm', 'install', '--save-dev', '--save-exact'], 'npm'); // no spec
    refused(['npm', 'install', '--save-dev', '--save-exact', 'not-a-compat-tool@1.0.0'], 'npm');
    refused(['izzy-ds', 'tools', 'fetch', 'android', '--root', '../x'], null);
    refused(['izzy-ds', 'tools', 'fetch', 'android', '--all', '--root', 'apps'], null);
    refused(['izzy-ds', 'tools', 'fetch', 'desktop'], null);
    refused(['izzy-ds', 'check'], null);
    for (const dir of ['../x', 'Sources/tools', '.izzy-ds/ios', '.izzy-ds/ios/../../x', '.izzy-ds/ios/./tools', '.izzy-ds/ios//tools', '/abs/.izzy-ds/ios/tools']) {
      refused(['swift', 'package', '--package-path', dir, 'resolve'], null);
    }
    for (const p of ['/abs/App.xcodeproj', '../App.xcodeproj', '-App.xcodeproj', 'ios/App.xcworkspace']) {
      refused(['xcodebuild', '-resolvePackageDependencies', '-project', p], null);
    }
    refused(['xcodebuild', '-resolvePackageDependencies', '-workspace', 'ios/App.xcodeproj'], null);
    refused(['xcodebuild', '-resolvePackageDependencies', '-workspace', 'ios/App.xcworkspace'], null); // review L04: xcodebuild needs a scheme
    refused(['xcodebuild', '-resolvePackageDependencies', '-project', 'ios/App.xcodeproj', '-skipPackagePluginValidation'], null);
    refused(['xcodebuild', 'build', '-project', 'ios/App.xcodeproj'], null);
    refused(['npm', 'install', 'a&b'], 'npm');
    refused(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude cursor', '--scope=project'], 'npm');
    refused(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude,claude', '--scope=project'], 'npm');
    refused(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=', '--scope=project'], 'npm');
    refused(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=gemini', '--scope=project'], 'npm');
    refused([], 'npm');
  });

  it('names the command and the reason in its message', () => {
    const e = refused(['sh', '-c', 'x'], 'npm');
    expect(e.message).toContain('sh -c x');
    expect(e.message).toContain('(rule run-allowlist)');
  });
});

describe('finalizePlan: the plan-time run check', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  const draft = (command: string[], packageManager: PackageManager | null): PlanDraft => ({
    command: 'init',
    phase: 'test',
    createdAt: '2026-10-30',
    packageManager,
    steps: [{ kind: 'run', command, description: 'test input' }],
  });

  it('refuses a run step outside the allowlist before anything is written', async () => {
    await expect(finalizePlan(root, draft(['sh', '-c', 'x'], 'npm'))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'run-allowlist' });
    await expect(finalizePlan(root, draft(['pnpm', 'install'], 'npm'))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'run-allowlist' });
    expect(existsSync(`${root}/.izzy-ds/plan.json`)).toBe(false);
  });

  it('keeps an allowed run step', async () => {
    const plan = await finalizePlan(root, draft(['npm', 'install'], 'npm'));
    expect(plan.steps).toEqual([{ kind: 'run', command: ['npm', 'install'], description: 'test input' }]);
  });
});
