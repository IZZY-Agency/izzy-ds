// Review H20: the run allowlist judges the Xcode container of `xcodebuild -resolvePackageDependencies` as a typed
// repo-relative path, so `My App.xcodeproj` and `Café.xcworkspace` are ordinary; the command and its flags stay exact.
// Every path here is a test input.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finalizePlan } from '../../../src/lifecycle/plan/finalize.js';
import { makeRepo, removeRepo } from '../../support/repo.js';
import { assertRunAllowed } from '../../../src/lifecycle/plan/run.js';
import { OwnershipError } from '../../../src/lifecycle/plan/ownership.js';

const COMPAT = { tools: {} } as unknown as Parameters<typeof assertRunAllowed>[1];
const allowed = (argv: string[]) => assertRunAllowed(argv, COMPAT, null, '.');

describe('assertRunAllowed: the Xcode container (review H20)', () => {
  it.each([
    ['-project', 'My App.xcodeproj'],
    ['-project', 'ios/Café App/Café.xcodeproj'],
    ['-workspace', 'Café.xcworkspace'],
    ['-workspace', 'apps/日本/App.xcworkspace'],
    ['-project', 'App.xcodeproj'],
  ])('allows %s %j', (flag, target) => {
    expect(() => allowed(['xcodebuild', '-resolvePackageDependencies', flag, target])).not.toThrow();
  });

  it.each([
    ['-project', '../Other.xcodeproj'],
    ['-project', 'a//App.xcodeproj'],
    ['-project', '/abs/App.xcodeproj'],
    ['-project', '-App.xcodeproj'],
    ['-project', 'App\u0007.xcodeproj'],
    ['-project', 'App\u0085.xcodeproj'],
    ['-project', 'App.xcworkspace'],
    ['-workspace', 'App.xcodeproj'],
    ['-project', 'a\\b.xcodeproj'],
  ])('refuses %s %j', (flag, target) => {
    expect(() => allowed(['xcodebuild', '-resolvePackageDependencies', flag, target])).toThrow(OwnershipError);
  });

  it('keeps the command and its flags exact: a space or non-ASCII anywhere else is still refused', () => {
    for (const argv of [
      ['xcodebuild', '-resolvePackageDependencies', '-project', 'My App.xcodeproj', '-x'],
      ['xcodebuild', '-resolvePackageDependencies ', '-project', 'App.xcodeproj'],
      ['xcodebuild', '-resolvePackageDependencies', '-projéct', 'App.xcodeproj'],
      ['swift', 'package', '--package-path', '.izzy-ds/ios/my tools', 'resolve'],
    ]) {
      expect(() => allowed(argv), JSON.stringify(argv)).toThrow(OwnershipError);
    }
  });
});

describe('finalizePlan keeps the emitted resolve step for a project named with a space and non-ASCII (review H20)', () => {
  let root: string;
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  it.each(['My App.xcodeproj', 'Caf\u00e9/Caf\u00e9 App.xcodeproj'])('%s', async (project) => {
    // the command iosInstallSteps emits (steps.ts: ['xcodebuild', '-resolvePackageDependencies', '-project', project])
    const command = ['xcodebuild', '-resolvePackageDependencies', '-project', project];
    const plan = await finalizePlan(root, { command: 'init', phase: 'test', createdAt: '2026-12-15', steps: [{ kind: 'run', command, description: 'Resolve Swift package dependencies' }] });
    expect(plan.steps.filter((s) => s.kind === 'run').map((s) => (s as { command: string[] }).command)).toEqual([command]);
  });
});
