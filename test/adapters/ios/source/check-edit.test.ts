// `check --tier edit` over the registered iOS adapter (review codex-1 R03 and R15), through runCheck: the adapter is
// createIosAdapter over controlled deps (test inputs: a fake Xcode, SwiftLint, checker and package from support.ts), so
// nothing here needs Xcode or a Mac. The developer dir's policy at edit is one (tierDeveloperDir): the developer gets
// exactly one error, and its advice works when followed; the snapshot runner's pin is not compared at edit.
import { realpathSync } from 'node:fs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIosAdapter } from '../../../../src/adapters/ios/index.js';
import { editDeveloperDirRefused } from '../../../../src/adapters/ios/toolchain.js';
import type { Exec } from '../../../../src/adapters/ios/exec.js';
import { LAST_REPORT_PATH, runCheck } from '../../../../src/check/run.js';
import type { Compat } from '../../../../src/core/compat.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import { testRegistry } from '../../../support/fixtures.js';
import { tempDir } from '../../../helpers/temp.js';
import { deps, fakeXcode, isSwiftLint, OPTIONS, repo, tools } from './support.js';

const FILE = 'ios/App/A.swift';
const COMPAT: Compat = { izzyDs: '0.0.0', tools: { swiftlint: '0.65.1' } }; // test input: SwiftLint's pin alone, as compat.json has it
const SCOPE: CheckScope = { all: false, files: [FILE], components: [] };

function config(developerDir: string): string {
  const ios = { level: 'strict', source: ['ios/**/*.swift'], options: { ...OPTIONS, developerDir } };
  return JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { ios }, outputs: ['ios'] });
}

async function check(developerDir: string, env: NodeJS.ProcessEnv) {
  const root = await repo({ '.izzy-ds/config.json': config(developerDir), 'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.text.default'])), [FILE]: '// test input\nlet a = 1\n' });
  const { exec, calls } = tools();
  const ios = createIosAdapter(() => deps(exec, { env }));
  const report = await runCheck({ root, tier: 'edit', scope: SCOPE }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [ios], coreChecks: [], compat: COMPAT } });
  return { results: report.results.filter((r) => r.scope === 'ios').map((r) => [r.unit, r.outcome, r.detail]), calls };
}

describe('check --tier edit with platforms.ios.options.developerDir', () => {
  it('and no DEVELOPER_DIR: exactly one error, the edit refusal, and nothing started', async () => {
    const dir = fakeXcode();
    const { results, calls } = await check(dir, { PATH: '/usr/bin' });
    expect(results).toEqual([['ios:compat:xcode', 'error', editDeveloperDirRefused(dir).message]]);
    expect(calls).toEqual([]);
  });

  it('stale, with DEVELOPER_DIR set as the refusal advises: the file is checked with DEVELOPER_DIR', async () => {
    const env = fakeXcode();
    const { results, calls } = await check('/nonexistent', { DEVELOPER_DIR: env, PATH: '/usr/bin' });
    expect(results).toEqual([[`ios:source:${FILE}`, 'pass', undefined]]);
    const launches = calls.filter(isSwiftLint);
    expect(launches.map((c) => c.args[0])).toContain('lint');
    for (const c of launches) expect(c.opts.env.DEVELOPER_DIR).toBe(realpathSync(env)); // compat's `version` too
  });
});

// Issue #121: `--changed` hands over a changed name no path can hold beside the scope (src/cli/commands/check.ts `rejected`)
describe.skipIf(process.platform === 'win32')('check --tier edit with a changed Swift file whose name no path can hold', () => {
  it('is an error with that file alone in the change, and nothing when no source glob takes it', async () => {
    const env = { DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' };
    const root = await repo({ '.izzy-ds/config.json': config(env.DEVELOPER_DIR), 'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.text.default'])), [FILE]: '// test input\nlet a = 1\n' });
    const ios = createIosAdapter(() => deps(tools().exec, { env }));
    const edit = async (name: string) => {
      writeFileSync(path.join(root, name), '// test input\n');
      const opts = { root, tier: 'edit' as const, scope: { all: false as const, files: [], components: [] }, rejected: [name] };
      const report = await runCheck(opts, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [ios], coreChecks: [], compat: COMPAT } });
      return report.results.filter((r) => r.scope === 'ios').map((r) => [r.unit, r.outcome]);
    };
    expect(await edit('ios/App/o\\dd.swift')).toEqual([['ios:source:unread:"ios/App/o\\\\dd.swift"', 'error']]);
    expect(await edit('ios/App/o\\dd.md')).toEqual([]);
  });
});

// The check's report goes up as a CI artifact. What the adapter refuses or throws before a stage, or out of one, becomes a
// unit of the check itself, past no stage's cleaning (review 2, 2). The home folder and the paths under it are test inputs.
describe('the stored report names no home folder', () => {
  async function stored(tier: 'edit' | 'pr', developerDir: string, env: NodeJS.ProcessEnv, exec: (root: string, real: Exec) => Exec = (_root, real) => real) {
    const root = await repo({ '.izzy-ds/config.json': config(developerDir), 'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.text.default'])), [FILE]: '// test input\nlet a = 1\n' });
    const ios = createIosAdapter(() => deps(exec(root, tools().exec), { env }));
    await runCheck({ root, tier, scope: SCOPE }, { readOnly: false, host: 'darwin', env: {}, deps: { adapters: [ios], coreChecks: [], compat: COMPAT } });
    const text = readFileSync(path.join(root, LAST_REPORT_PATH), 'utf8');
    const report = JSON.parse(text) as { results: { unit: string; detail?: string }[] };
    return { root, text, detail: (unit: string) => report.results.find((r) => r.unit === unit)?.detail };
  }

  it('of a configured Xcode path that is no Xcode', async () => {
    const home = tempDir('izzy-ios-home-');
    const { text, detail } = await stored('pr', path.join(home, 'Xcode-test-input.app'), { HOME: home, PATH: '/usr/bin' });
    expect(detail('ios:compat:xcode')).toMatch(/^platforms\.ios\.options\.developerDir is ~\/Xcode-test-input\.app, which is not a full Xcode /);
    expect(text).not.toContain(home);
  });

  it('of a DEVELOPER_DIR that is no Xcode', async () => {
    const home = tempDir('izzy-ios-home-');
    const root = await repo({ '.izzy-ds/config.json': JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { ios: { level: 'strict', source: ['ios/**/*.swift'], options: OPTIONS } }, outputs: ['ios'] }), 'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.text.default'])) });
    const ios = createIosAdapter(() => deps(tools().exec, { env: { HOME: home, DEVELOPER_DIR: path.join(home, 'nowhere'), PATH: '/usr/bin' } }));
    await runCheck({ root, tier: 'pr', scope: SCOPE }, { readOnly: false, host: 'darwin', env: {}, deps: { adapters: [ios], coreChecks: [], compat: COMPAT } });
    const text = readFileSync(path.join(root, LAST_REPORT_PATH), 'utf8');
    expect(text).toContain('DEVELOPER_DIR is ~/nowhere, which is not a full Xcode');
    expect(text).not.toContain(home);
  });

  // a launch that throws is no refusal of a tool: the check stores its message as it comes
  it.each([
    ['the compatibility probe', 'version', 'ios:compat'],
    ['a stage', 'lint', 'ios:source'],
  ])('of an error thrown out of %s', async (_where, command, unit) => {
    const home = tempDir('izzy-ios-home-');
    const throwing = (root: string, real: Exec): Exec => (file, args, opts) => {
      if (args[0] !== command) return real(file, args, opts);
      return Promise.reject(new Error(`test input: cannot start ${home}/bin/tool in ${root}/ios`));
    };
    const { root, text, detail } = await stored('edit', '/nonexistent', { HOME: home, DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' }, throwing);
    expect(detail(unit)).toContain('test input: cannot start ~/bin/tool in ios');
    expect(text).not.toContain(home);
    expect(text).not.toContain(root);
  });
});
