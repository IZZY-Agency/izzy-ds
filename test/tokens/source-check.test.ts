// Runs tokenSourceCheck against a copy of the test/fixtures/tokens/basic fixture (a test input, not a real brand).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreChecks } from '../../src/check/core-checks.js';
import { loadConfig, type Config } from '../../src/core/config.js';
import type { CoreCheckContext } from '../../src/core/seams.js';
import { tokenSourceCheck } from '../../src/tokens/source-check.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

async function contextFor(role?: Config['role']): Promise<CoreCheckContext> {
  const config = await loadConfig(root);
  return { root, config: role ? { ...config, role } : config, registry: null, specs: [], tier: 'pr', scope: { all: true } };
}

describe('tokenSourceCheck', () => {
  it('is named tokens-source at the spec stage and is listed in coreChecks', () => {
    expect([tokenSourceCheck.name, tokenSourceCheck.stage]).toEqual(['tokens-source', 'spec']);
    expect(coreChecks).toContain(tokenSourceCheck);
  });

  it('passes on a valid source', async () => {
    expect(await tokenSourceCheck.run(await contextFor())).toEqual([
      { unit: 'core:tokens:source', scope: 'core', stage: 'spec', outcome: 'pass', findings: [] },
    ]);
  });

  it('errors with the TokenSourceError message on an invalid source', async () => {
    const file = path.join(root, RESOLVER_PATH);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"2025.10"', '"2025.07"'));
    const [unit, ...rest] = await tokenSourceCheck.run(await contextFor());
    expect(rest).toEqual([]);
    expect(unit).toMatchObject({ unit: 'core:tokens:source', scope: 'core', stage: 'spec', outcome: 'error', findings: [] });
    expect(unit!.detail).toContain(RESOLVER_PATH);
    expect(unit!.detail).toContain(`${RESOLVER_PATH}: version: `);
  });

  it('returns [] in a consumer without reading anything', async () => {
    fs.rmSync(path.join(root, 'tokens'), { recursive: true, force: true });
    expect(await tokenSourceCheck.run(await contextFor('consumer'))).toEqual([]);
  });
});
