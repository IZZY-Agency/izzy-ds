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
// The resolve as iosInstallSteps emits it (review L04): a workspace goes with its scheme, as xcodebuild requires.
const resolve = (flag: string, target: string, scheme = 'App') =>
  ['xcodebuild', '-resolvePackageDependencies', flag, target, ...(flag === '-workspace' ? ['-scheme', scheme] : [])];

describe('assertRunAllowed: the Xcode container (review H20)', () => {
  it.each([
    ['-project', 'My App.xcodeproj'],
    ['-project', 'ios/Café App/Café.xcodeproj'],
    ['-workspace', 'Café.xcworkspace'],
    ['-workspace', 'apps/日本/App.xcworkspace'],
    ['-project', 'App.xcodeproj'],
  ])('allows %s %j', (flag, target) => {
    expect(() => allowed(resolve(flag, target))).not.toThrow();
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
    expect(() => allowed(resolve(flag, target))).toThrow(OwnershipError);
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

// Review L04: `xcodebuild -resolvePackageDependencies -workspace <w>` without a scheme exits 64 on Xcode 27.0 ("If you
// specify a workspace then you must also specify a scheme"), so the allowlist takes the workspace only with `-scheme
// <scheme>`, in exactly that order, and the project form only without one. The scheme is a typed operand.
describe('assertRunAllowed: the workspace resolve takes exactly a typed scheme (review L04)', () => {
  const problem = (argv: string[]) => {
    try {
      allowed(argv);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  };
  it.each(['App', 'My App', 'Caf\u00e9 (iOS)', 'App-Dev', '\u65e5\u672c'])('allows -workspace App.xcworkspace -scheme %j', (scheme) => {
    expect(problem(resolve('-workspace', 'App.xcworkspace', scheme))).toBeNull();
  });
  it('refuses the workspace without a scheme, naming the form it needs', () => {
    expect(problem(['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace'])).toContain('-workspace <\u2026>.xcworkspace -scheme <scheme>');
  });
  it.each([
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', '']],
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', '-App']],
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme']],
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', 'App', '-x']],
    [['xcodebuild', '-resolvePackageDependencies', '-scheme', 'App', '-workspace', 'App.xcworkspace']],
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-sch\u00e9me', 'App']],
    [['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-target', 'App']],
    [['xcodebuild', '-resolvePackageDependencies', '-project', 'App.xcodeproj', '-scheme', 'App']],
  ])('refuses %j', (argv) => {
    expect(problem(argv)).not.toBeNull();
  });
});

// Review L05 (b): the typed path and the typed scheme refuse any character a reader can't see or tell from a plain space,
// naming its code point. Each is a test input.
describe('assertRunAllowed: no invisible character in the typed path or scheme (review L05)', () => {
  const cases: [string, string][] = [
    ['U+0007', '\u0007'], // Cc
    ['U+200B', '\u200b'], // Cf: zero width space
    ['U+FEFF', '\ufeff'], // Cf: byte order mark
    ['U+E000', '\ue000'], // Co
    ['U+D800', '\ud800'], // Cs: a lone surrogate
    ['U+0378', '\u0378'], // Cn: unassigned
    ['U+2028', '\u2028'], // Zl
    ['U+2029', '\u2029'], // Zp
    ['U+00A0', '\u00a0'], // Zs: no-break space
    ['U+3000', '\u3000'], // Zs: ideographic space
    ['U+2009', '\u2009'], // Zs: thin space
    ['U+034F', '\u034f'], // default-ignorable (Mn): combining grapheme joiner
    ['U+FE0F', '\ufe0f'], // default-ignorable (Mn): variation selector
    ['U+3164', '\u3164'], // default-ignorable (Lo): Hangul filler
    ['U+115F', '\u115f'], // default-ignorable (Lo): Hangul choseong filler
  ];
  const message = (argv: string[]) => {
    try {
      allowed(argv);
      return '';
    } catch (err) {
      return (err as Error).message;
    }
  };
  it.each(cases)('refuses %s in the project, the workspace and the scheme, naming it', (code, c) => {
    for (const argv of [resolve('-project', `My${c}App.xcodeproj`), resolve('-workspace', `My${c}App.xcworkspace`), resolve('-workspace', 'App.xcworkspace', `App${c}`)]) {
      expect(message(argv), JSON.stringify(argv)).toContain(code);
    }
  });
  it('a plain space and letters of any script stay allowed', () => {
    expect(message(resolve('-project', 'My App/Caf\u00e9 \u65e5\u672c.xcodeproj'))).toBe('');
    expect(message(resolve('-workspace', 'My App.xcworkspace', 'My Scheme'))).toBe('');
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
