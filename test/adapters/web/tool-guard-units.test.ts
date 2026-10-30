// A refusal by the trust-boundary hook surfaces as one error unit per tool, in place of that tool's units, even when
// the tool swallowed the error it got (PR #13 ruling). The repo and packages below are test inputs.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { guardedSource } from '../../../src/adapters/web/tool-guard.js';
import { importFromProject } from '../../../src/adapters/web/tools.js';
import type { CheckUnitResult } from '../../../src/core/types.js';

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-tool-guard-units-')));
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  const write = async (rel: string, body: string) => {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), body);
  };
  // a stylelint that swallows the failure of a lazy import of a committed plugin
  await write('node_modules/stylelint/package.json', JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './index.mjs' }));
  await write('node_modules/stylelint/index.mjs', "export async function lint() {\n  try { await import('plugin'); } catch { /* swallowed */ }\n  return 'linted';\n}\n");
  await write('node_modules/plugin/package.json', JSON.stringify({ name: 'plugin', version: '1.0.0', type: 'module', exports: './index.mjs' }));
  await write('node_modules/plugin/index.mjs', 'export default {};\n');
  execFileSync('git', ['add', '-f', 'node_modules/plugin'], { cwd: dir, stdio: 'ignore' });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const unit = (id: string, outcome: CheckUnitResult['outcome']): CheckUnitResult => ({ unit: id, scope: 'web', stage: 'source', outcome, findings: [] });

describe('guardedSource', () => {
  it("replaces a refused tool's units with one error unit, and keeps every other tool's", async () => {
    const units = await guardedSource(dir, async () => {
      const stylelint = await importFromProject<{ lint(): Promise<string> }>(dir, 'stylelint');
      expect(await stylelint.lint()).toBe('linted'); // it swallowed the refusal
      return [unit('web:source:eslint:b.jsx', 'pass'), unit('web:source:stylelint:a.css', 'pass'), unit('web:source:stylelint:c.css', 'pass')];
    });
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['web:source:eslint:b.jsx', 'pass'],
      ['web:source:stylelint', 'error'],
    ]);
    expect(units[1]!.detail).toContain('node_modules/plugin/index.mjs');
    expect(units[1]!.detail).toContain('imported by stylelint');
  });

  it('gives the refused tool its error unit when the run throws for it', async () => {
    const units = await guardedSource(dir, async () => {
      await (await importFromProject<{ lint(): Promise<string> }>(dir, 'stylelint')).lint();
      throw new Error('the run failed after the refusal');
    });
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['web:source', 'error'],
      ['web:source:stylelint', 'error'],
    ]);
  });
});
