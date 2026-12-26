// Issue #139: what izzy-ds knows of what each command it may run leaves behind (run-leaves.ts), keyed by the command's form.
// Impeccable's paths are what `npx impeccable@4.7.0 install` wrote for each provider on 2026-12-26 (a real install each).
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCompat, type Compat } from '../../src/core/compat.js';
import type { PackageManager } from '../../src/core/seams.js';
import { RUN_FORMS, assertRunAllowed, runFormOf, type RunForm } from '../../src/lifecycle/plan/run.js';
import { formOf, leavesOf } from '../../src/lifecycle/plan/run-leaves.js';

let compat: Compat;
beforeAll(async () => {
  compat = await loadCompat();
});

// Every form the run allowlist takes, each with commands of that form (test inputs). The type makes a new form fail here
// until it has an example, and in run-leaves.ts until it has an entry. What this doesn't catch: new arguments accepted under a
// form that is here already (a new flag of `izzy-ds build`, say). Whoever adds those to run.ts adds an example of them here.
const IMPECCABLE = ['install', '-y', '--providers=claude,codex', '--scope=project'];
const EXAMPLES: Record<RunForm, { argv: string[]; pm?: PackageManager; dir?: string; paths: string[]; more?: true }[]> = {
  install: [
    { argv: ['npm', 'install'], pm: 'npm', paths: ['node_modules/'] },
    { argv: ['npm', '--prefix', 'web', 'install'], pm: 'npm', dir: 'web', paths: ['web/node_modules/'] },
    { argv: ['pnpm', '--dir', 'web', 'install'], pm: 'pnpm', dir: 'web', paths: ['web/node_modules/'] },
    { argv: ['yarn', 'install'], pm: 'yarn-classic', paths: ['node_modules/'] },
    { argv: ['yarn', '--cwd', 'web', 'install'], pm: 'yarn-classic', dir: 'web', paths: ['web/node_modules/'] },
    { argv: ['yarn', '--cwd', 'web', 'install'], pm: 'yarn-berry', dir: 'web', paths: ['web/node_modules/', 'web/.pnp.cjs', 'web/.pnp.loader.mjs', 'web/.yarn/unplugged/', 'web/.yarn/install-state.gz'] },
    { argv: ['yarn', 'install'], pm: 'yarn-berry', paths: ['node_modules/', '.pnp.cjs', '.pnp.loader.mjs', '.yarn/unplugged/', '.yarn/install-state.gz'] },
  ],
  build: [
    { argv: ['izzy-ds', 'build'], paths: ['tokens-dist/'], more: true },
    { argv: ['izzy-ds', 'build'], dir: 'web', paths: ['tokens-dist/'], more: true },
    { argv: ['izzy-ds', 'build', '--only-delete=tokens-dist/a.css'], paths: ['tokens-dist/'], more: true },
    { argv: ['izzy-ds', 'build', '--only-delete=', '--only-write='], paths: ['tokens-dist/'] },
    { argv: ['izzy-ds', 'build', '--only-delete=', '--only-write=specs/index.md,.github/CODEOWNERS'], paths: ['tokens-dist/', 'specs/index.md', '.github/CODEOWNERS'] },
  ],
  'tools-fetch': [
    { argv: ['izzy-ds', 'tools', 'fetch', 'android'], paths: [] }, // it writes in the per-user cache, nothing in the project
    { argv: ['izzy-ds', 'tools', 'fetch', 'android', '--all'], paths: [] },
    { argv: ['izzy-ds', 'tools', 'fetch', 'android', '--root', '.', '--all'], paths: [] },
  ],
  'swift-resolve': [{ argv: ['swift', 'package', '--package-path', '.izzy-ds/ios/tools', 'resolve'], paths: ['.izzy-ds/ios/tools/.build/', '.izzy-ds/ios/tools/Package.resolved'] }],
  'xcode-resolve': [
    { argv: ['xcodebuild', '-resolvePackageDependencies', '-project', 'My App.xcodeproj'], paths: ['My App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'] },
    { argv: ['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', 'App'], paths: ['App.xcworkspace/xcshareddata/swiftpm/Package.resolved'] },
  ],
  impeccable: [
    { argv: ['npx', 'impeccable@4.7.0', ...IMPECCABLE], paths: ['.claude/skills/impeccable/', '.claude/agents/impeccable-*.md', '.agents/skills/impeccable/'] },
    { argv: ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=cursor', '--scope=project'], paths: ['.cursor/skills/impeccable/', '.cursor/agents/impeccable-*.md'] },
  ],
};
const at = (e: { pm?: PackageManager; dir?: string }) => ({ packageManager: e.pm ?? null, packageDir: e.dir ?? '.' });

describe('what each command leaves (issue #139)', () => {
  it('has an entry for every form the run allowlist takes, and the two agree on the form', () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual([...RUN_FORMS].sort());
    for (const form of RUN_FORMS) {
      for (const e of EXAMPLES[form]) {
        const said = JSON.stringify(e.argv);
        expect(() => assertRunAllowed(e.argv, compat, e.pm ?? null, e.dir ?? '.'), said).not.toThrow();
        expect(runFormOf(e.argv, compat, e.pm ?? null, e.dir ?? '.'), said).toBe(form);
        expect(formOf(e.argv), said).toBe(form);
        expect(leavesOf(e.argv, at(e))?.paths, said).toEqual(e.paths);
        expect(leavesOf(e.argv, at(e))?.more, said).toBe(e.more);
      }
    }
  });

  it("names impeccable's hook files, for either form of its command", () => {
    const hooks = ['.claude/settings.local.json', '.codex/hooks.json'];
    const plain = leavesOf(['npx', 'impeccable@4.7.0', ...IMPECCABLE], at({}))!;
    const neutral = leavesOf(['npx', '--prefix=/', 'impeccable@4.7.0', ...IMPECCABLE], at({}))!; // the form a later version runs
    expect(plain.hooks).toEqual(hooks);
    expect({ paths: neutral.paths, hooks: neutral.hooks }).toEqual({ paths: plain.paths, hooks });
    expect(leavesOf(['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=cursor', '--scope=project'], at({}))!.hooks).toEqual(['.cursor/hooks.json']);
  });

  it("names the node_modules beside the lockfile too, where a workspace's install puts it", () => {
    expect(leavesOf(['npm', '--prefix', 'apps/web', 'install'], { packageManager: 'npm', packageDir: 'apps/web', lockfile: 'package-lock.json' })!.paths).toEqual(['node_modules/', 'apps/web/node_modules/']);
  });

  it('has no entry for a command of no known form', () => {
    for (const argv of [[], ['make'], ['npx', 'other@1.0.0', 'install'], ['izzy-ds', 'check'], ['npm', 'run', 'x'], ['swift', 'build'], ['xcodebuild', 'build']]) {
      expect(leavesOf(argv, at({ pm: 'npm' })), JSON.stringify(argv)).toBeNull();
    }
  });
});
