// Configs, options and hosts below are test inputs.
import { describe, expect, it } from 'vitest';
import {
  builtPlatforms, offHostUnit, prepareAdapters, selectedPlatforms, selectionOf, type SelectedCoreCheckContext,
} from '../../src/check/prepare.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { stubAdapter } from '../support/stub-adapter.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';

const P = (level = 'baseline', extra = {}) => ({ level, ...extra });
const cfg = (platforms: Record<string, unknown>) => testConfig({ platforms, outputs: Object.keys(platforms) });
const reg = testRegistry(['color.action.primary', 'space.inline.md']);
const base = { root: '/r', cli: 'npx izzy-ds@0.0.0', registry: reg, specs: [], tier: 'pr' as const, scope: { all: true } as const };

describe('prepareAdapters', () => {
  it('ready only for platforms in config that have an adapter', () => {
    const r = prepareAdapters({ ...base, config: cfg({ web: P() }), adapters: [stubAdapter('web'), stubAdapter('ios')] });
    expect(r.ready.map((p) => p.platform)).toEqual(['web']);
    expect(r.errors).toEqual([]);
  });
  it('missing adapter gives ios:adapter', () => {
    const r = prepareAdapters({ ...base, config: cfg({ web: P(), ios: P() }), adapters: [stubAdapter('web')] });
    expect(r.errors.map((e) => e.unit)).toEqual(['ios:adapter']);
    expect(r.errors[0]!.outcome).toBe('error');
  });
  // PR #37 review G03, G09: the detail names the pinned izzy-ds it is given (cliCommand's form, stored; the terminal
  // rewrites it) and the registry where the config's layout reads it, with the command that restores it for the role: a
  // home's (and both's) registry is its build's output, a consumer's comes from its home (sync)
  it('null registry gives <p>:registry naming the registry, the pinned izzy-ds and the command for the role', () => {
    const cli = 'npx izzy-ds@0.0.0'; // test input: cliCommand's npx form
    const both = prepareAdapters({ ...base, cli, registry: null, config: cfg({ web: P() }), adapters: [stubAdapter('web')] });
    expect(both.errors[0]!.unit).toBe('web:registry');
    expect(both.errors[0]!.detail).toBe(`${REGISTRY_PATH} is missing; run npx izzy-ds@0.0.0 build`);
    const consumer = prepareAdapters({
      ...base, cli, registry: null, adapters: [stubAdapter('web')],
      config: testConfig({ role: 'consumer', home: { url: 'https://example.com/h.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }, platforms: { web: P() } }),
    });
    expect(consumer.errors[0]!.detail).toBe(`${HOME_DIR}/${REGISTRY_PATH} is missing; run npx izzy-ds@0.0.0 sync`) // .izzy-ds/home/tokens-dist/registry.json, from homeLayout;
  });
  it('invalid options give <p>:options naming the key', () => {
    const r = prepareAdapters({ ...base, config: cfg({ web: P('baseline', { options: { x: 1 } }) }), adapters: [stubAdapter('web')] });
    expect(r.errors[0]!.unit).toBe('web:options');
    expect(r.errors[0]!.detail).toMatch(/^platforms\.web\.options is invalid: x: /);
    expect(r.ready).toEqual([]);
  });
  it('ctx carries options, specs, tier and scope', () => {
    const specs = [testSpec({ name: 'Button' })];
    const scope = { all: false as const, files: ['a'], components: ['Button'] };
    const r = prepareAdapters({ ...base, specs, scope, tier: 'nightly', config: cfg({ web: P() }), adapters: [stubAdapter('web')] });
    const ctx = r.ready[0]!.ctx;
    expect(ctx.options).toEqual({});
    expect(ctx.specs).toBe(specs);
    expect(ctx.tier).toBe('nightly');
    expect(ctx.scope).toBe(scope);
    expect(ctx.registry).toBe(reg);
  });
  it('platforms filter skips unselected before options are parsed', () => {
    const config = cfg({ web: P('baseline', { options: { x: 1 } }), ios: P() });
    const adapters = [stubAdapter('web'), stubAdapter('ios')];
    const r = prepareAdapters({ ...base, config, adapters, platforms: ['ios'] });
    expect(r.ready.map((p) => p.platform)).toEqual(['ios']);
    expect(r.errors).toEqual([]);
    expect(prepareAdapters({ ...base, config, adapters, platforms: [] })).toEqual({ ready: [], errors: [] });
  });
  it('onHost follows adapter hosts', () => {
    const config = cfg({ ios: P() });
    const ios = stubAdapter('ios', { hosts: ['darwin'] });
    expect(prepareAdapters({ ...base, config, adapters: [ios], host: 'linux' }).ready[0]!.onHost).toBe(false);
    expect(prepareAdapters({ ...base, config, adapters: [ios], host: 'darwin' }).ready[0]!.onHost).toBe(true);
    expect(prepareAdapters({ ...base, config, adapters: [stubAdapter('ios')], host: 'linux' }).ready[0]!.onHost).toBe(true);
  });
});

describe('offHostUnit', () => {
  it('is a not-run ci-environment unit', () => {
    const [p] = prepareAdapters({ ...base, config: cfg({ ios: P() }), adapters: [stubAdapter('ios', { hosts: ['darwin'] })], host: 'linux' }).ready;
    expect(offHostUnit(p!, 'ios:source', 'source')).toEqual({
      unit: 'ios:source', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail: 'runs on darwin', requires: 'ci-environment',
    });
  });
});

describe('platform selection', () => {
  const all = cfg({ android: P(), web: P(), ios: P() });
  it('orders and filters', () => {
    expect(builtPlatforms(all)).toEqual(['web', 'ios', 'android']);
    expect(selectedPlatforms(all, ['ios', 'web'])).toEqual(['web', 'ios']);
    expect(selectedPlatforms(all)).toEqual(['web', 'ios', 'android']);
    expect(selectedPlatforms(all, [])).toEqual([]);
  });
  it('selectionOf', () => {
    const ctx = { root: '/r', config: all, registry: null, specs: [], tier: 'pr' as const, scope: { all: true } as const };
    expect(selectionOf(ctx)).toEqual({ platforms: ['web', 'ios', 'android'], host: process.platform });
    const selection = { platforms: ['ios' as const], host: 'linux' as const };
    expect(selectionOf({ ...ctx, selection } as SelectedCoreCheckContext)).toBe(selection);
  });
});

describe('test doubles', () => {
  it('stub defaults', async () => {
    const s = stubAdapter('web');
    const ctx = prepareAdapters({ ...base, config: cfg({ web: P() }), adapters: [s] }).ready[0]!.ctx;
    expect(await s.tokenUsage(ctx, ['a'])).toEqual({});
    expect(await s.dependencies(ctx, ['a'])).toEqual({});
    expect(await s.toolVersions('/r')).toEqual({});
    expect(await s.run(ctx, 'source')).toEqual([]);
    expect(s.calls.map((c) => c.method)).toEqual(['tokenUsage', 'dependencies', 'toolVersions', 'run']);
  });
  it('testRegistry types', () => {
    expect(reg.tokens.map((t) => t.type)).toEqual(['color', 'dimension']);
  });
});
