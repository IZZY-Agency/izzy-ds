// Runs homeCheck against a copy of the test/fixtures/tokens/basic fixture (test inputs, not a real brand; see
// test/helpers/tokens-fixture.ts) with a stub `run`.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type Config } from '../../src/core/config.js';
import type { CoreCheckContext } from '../../src/core/seams.js';
import type { CheckUnitResult } from '../../src/core/types.js';
import { SOURCE_INVALID, homeCheck } from '../../src/tokens/check-support.js';
import { KitFileError, TokenSourceError } from '../../src/tokens/errors.js';
import { loadTokenSource, type TokenSource } from '../../src/tokens/resolve.js';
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

const stub = (impl: (ctx: CoreCheckContext, source: TokenSource) => Promise<CheckUnitResult[]>) => vi.fn(impl);

describe('homeCheck', () => {
  it('returns [] in a consumer without reading tokens', async () => {
    fs.rmSync(path.join(root, 'tokens'), { recursive: true, force: true });
    const run = stub(async () => []);
    const check = homeCheck('x', 'spec', 'core:x', run);
    expect([check.name, check.stage]).toEqual(['x', 'spec']);
    expect(await check.run(await contextFor('consumer'))).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('passes the loaded source to run', async () => {
    const result: CheckUnitResult[] = [{ unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'pass', findings: [] }];
    const run = stub(async () => result);
    const ctx = await contextFor();
    expect(await homeCheck('x', 'spec', 'core:x', run).run(ctx)).toBe(result);
    expect(run).toHaveBeenCalledTimes(1);
    const [passedCtx, source] = run.mock.calls[0]!;
    expect(passedCtx).toBe(ctx);
    expect(source.set).toEqual((await loadTokenSource(root)).set);
    expect(source.name).toBe('Fixture System');
  });

  it('maps an invalid token source to one not-run unit', async () => {
    const file = path.join(root, RESOLVER_PATH);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"2025.10"', '"2025.07"'));
    const run = stub(async () => []);
    expect(await homeCheck('x', 'spec', 'core:x', run).run(await contextFor())).toEqual([
      { unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'not-run', findings: [], detail: 'token source invalid (see core:tokens:source)' },
    ]);
    expect(run).not.toHaveBeenCalled();
    expect(SOURCE_INVALID).toBe('token source invalid (see core:tokens:source)');
    expect(await homeCheck('y', 'freshness', 'core:y', run).run(await contextFor())).toEqual([
      { unit: 'core:y', scope: 'core', stage: 'freshness', outcome: 'not-run', findings: [], detail: SOURCE_INVALID },
    ]);
  });

  it('maps a TokenSourceError thrown by run to one not-run unit', async () => {
    const run = stub(async () => {
      throw new TokenSourceError('tokens/a.tokens.json', 'bad');
    });
    expect(await homeCheck('x', 'spec', 'core:x', run).run(await contextFor())).toEqual([
      { unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'not-run', findings: [], detail: SOURCE_INVALID },
    ]);
  });

  it('maps a kit-file error to one error unit', async () => {
    const run = stub(async () => {
      throw new KitFileError('tokens/contrast.json', 'pairs[0]', 'bad');
    });
    expect(await homeCheck('x', 'spec', 'core:x', run).run(await contextFor())).toEqual([
      { unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: 'tokens/contrast.json: pairs[0]: bad' },
    ]);
  });

  it('maps any other throw to one error unit', async () => {
    const run = stub(async () => {
      throw new Error('boom');
    });
    expect(await homeCheck('x', 'spec', 'core:x', run).run(await contextFor())).toEqual([
      { unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: 'boom' },
    ]);
  });
});
