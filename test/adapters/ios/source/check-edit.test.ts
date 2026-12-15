// `check --tier edit` over the registered iOS adapter (review codex-1 R03 and R15), through runCheck: the adapter is
// createIosAdapter over controlled deps (test inputs: a fake Xcode, SwiftLint, checker and package from support.ts), so
// nothing here needs Xcode or a Mac. The developer dir's policy at edit is one (tierDeveloperDir): the developer gets
// exactly one error, and its advice works when followed; the snapshot runner's pin is not compared at edit.
import { realpathSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createIosAdapter } from '../../../../src/adapters/ios/index.js';
import { editDeveloperDirRefused } from '../../../../src/adapters/ios/toolchain.js';
import { runCheck } from '../../../../src/check/run.js';
import type { Compat } from '../../../../src/core/compat.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import { testRegistry } from '../../../support/fixtures.js';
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
