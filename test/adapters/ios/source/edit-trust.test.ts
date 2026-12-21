// What the edit tier may start (Plan 5 Task 11, trust ruling): SwiftLint loads Xcode's sourcekitd from the developer
// dir, and a developer dir the repository names (platforms.ios.options.developerDir) can't be listed for the trust record,
// so the edit tier refuses it; the tiers the developer starts use it as before. And the kit's SwiftLint config, which
// the trust resolver leaves out, is written again from the kit's own text before every SwiftLint run. Every file, tool
// answer and value here is a test input (support.ts).
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { swiftlintConfigYaml } from '../../../../src/adapters/ios/source/swiftlint-config.js';
import { SWIFTLINT_CHUNK, SWIFTLINT_CONFIG } from '../../../../src/adapters/ios/source/swiftlint.js';
import { ctx, deps, fakeXcode, isChecker, isSwiftLint, repo, tools } from './support.js';

const SWIFT = { 'ios/App/A.swift': '// test input\nlet a = 1\n' };
const noGate = { catalogGate: async () => [] };

describe('a developer dir the repository names', () => {
  it('is refused at edit: one ios:source:xcode error naming the option and DEVELOPER_DIR, and nothing is started', async () => {
    const root = await repo(SWIFT);
    const dir = fakeXcode();
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'edit', options: { developerDir: dir } }), deps(exec, { env: { PATH: '/usr/bin' } }));
    expect(units).toEqual([{
      unit: 'ios:source:xcode', scope: 'ios', stage: 'source', outcome: 'error', findings: [],
      detail: `platforms.ios.options.developerDir names ${dir}, which the edit tier doesn't use: SwiftLint loads Xcode's sourcekitd from it, and izzy-ds can't list everything that loads for this repository's trust record, so nothing was run; set DEVELOPER_DIR in the environment to that Xcode's Contents/Developer folder instead (check at the pr and nightly tiers uses the option as it is)`,
    }]);
    expect(calls).toEqual([]);
  });

  it('is used at pr, as before', async () => {
    const root = await repo(SWIFT);
    const dir = fakeXcode();
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'pr', options: { developerDir: dir } }), deps(exec), noGate);
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    const lint = calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint');
    expect(lint.map((c) => c.opts.env.DEVELOPER_DIR)).toEqual([realpathSync(dir)]);
  });

  // ruling (d) after the report: the refusal's advice works when followed. With DEVELOPER_DIR set, the edit tier uses it
  // and leaves the option to the tiers the developer starts.
  it('at edit, with the option set and DEVELOPER_DIR set as the refusal advises, runs with DEVELOPER_DIR', async () => {
    const root = await repo(SWIFT);
    const env = fakeXcode();
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'edit', options: { developerDir: fakeXcode() } }), deps(exec, { env: { DEVELOPER_DIR: env, PATH: '/usr/bin' } }));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    const lint = calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint');
    expect(lint.map((c) => c.opts.env.DEVELOPER_DIR)).toEqual([realpathSync(env)]);
  });

  it('DEVELOPER_DIR from the environment runs at edit', async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'edit' }), deps(exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    expect(calls.some(isChecker)).toBe(true);
  });
});

describe("the kit's SwiftLint config", () => {
  it('is written again from the kit text before every SwiftLint run at edit, whatever the repository left there', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= SWIFTLINT_CHUNK; i++) files[`ios/App/F${String(i).padStart(3, '0')}.swift`] = '// test input\nlet f = 1\n';
    const root = await repo(files);
    mkdirSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), { recursive: true });
    const left = 'parent_config: elsewhere.yml # test input: what a repository could leave in the cache\n';
    writeFileSync(path.join(root, SWIFTLINT_CONFIG), left);
    const seen: string[] = [];
    // review codex-1 R04: the cache is replaced after each launch, so the second chunk sees the kit text only if it is
    // written again before that launch
    const { exec, calls } = tools({ lint: () => { seen.push(readFileSync(path.join(root, SWIFTLINT_CONFIG), 'utf8')); writeFileSync(path.join(root, SWIFTLINT_CONFIG), left); return { stdout: '[]\n' }; } });
    await runIosSource(ctx(root, { tier: 'edit' }), deps(exec));
    expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint')).toHaveLength(2); // two chunks
    expect(seen).toEqual([swiftlintConfigYaml(), swiftlintConfigYaml()]);
  });
});
