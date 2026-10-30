// Inputs are test inputs (see test/fixtures/web-pseudo/README.md).
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { webPseudoGenerator } from '../../../src/adapters/web/pseudo/generator.js';
import { generators } from '../../../src/build/generators.js';
import { loadConfig } from '../../../src/core/config.js';

const FIXTURE = path.resolve('test/fixtures/web-pseudo');

describe('webPseudoGenerator', () => {
  it('is registered exactly once', () => {
    expect(generators.filter((g) => g === webPseudoGenerator)).toHaveLength(1);
    expect(generators.filter((g) => g.name === 'web-pseudo-locale')).toHaveLength(1);
  });
  it('importing generator.ts on its own leaves generators unchanged', async () => {
    vi.resetModules();
    const fresh = await import('../../../src/adapters/web/pseudo/generator.js');
    const registry = await import('../../../src/build/generators.js');
    // generator.ts pushed nothing: the registry's array literal holds the generator exactly once
    expect(registry.generators.filter((g) => g === fresh.webPseudoGenerator)).toHaveLength(1);
    expect(registry.generators.filter((g) => g.name === 'web-pseudo-locale')).toHaveLength(1);
  });
  it('runs in a home and in a consumer', () => expect(webPseudoGenerator.roles).toEqual(['home', 'consumer']));
  it('is checked by web/pseudo-locale-stale', () => expect(webPseudoGenerator.checkedElsewhere).toBe(true));
  it('generates the same files for a consumer and for both', async () => {
    const config = await loadConfig(FIXTURE);
    const consumer = await webPseudoGenerator.generate(FIXTURE, { ...config, role: 'consumer' });
    const both = await webPseudoGenerator.generate(FIXTURE, { ...config, role: 'both' });
    expect(consumer.length).toBe(2);
    expect(consumer).toEqual(both);
  });
  it('returns [] without a web platform', async () => {
    const config = await loadConfig(FIXTURE);
    expect(await webPseudoGenerator.generate(FIXTURE, { ...config, platforms: {} })).toEqual([]);
  });
});
