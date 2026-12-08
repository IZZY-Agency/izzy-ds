// Test-only builders; every value is a labelled test input.
import type { Config } from '../../src/core/config.js';
import { parseConfig } from '../../src/core/config.js';
import { platformNames, type DtcgType } from '../../src/core/names.js';
import type { Registry } from '../../src/core/registry.js';
import type { Spec } from '../../src/core/seams.js';

export function testConfig(over: Record<string, unknown> = {}): Config {
  return parseConfig(
    JSON.stringify({
      version: 1,
      role: 'both',
      prefix: 'izzy',
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      a11yLevel: 'AA',
      core: { level: 'strict' },
      ...over,
    }),
  );
}

export function testRegistry(names: string[], aliases: Record<string, string[]> = {}): Registry {
  return {
    version: 1,
    prefix: 'izzy',
    tokens: names.map((name) => {
      const type: DtcgType = name.startsWith('color.') ? 'color' : 'dimension';
      return { name, type, tier: 'semantic' as const, names: platformNames(name, type, 'izzy'), aliases: aliases[name] ?? [] };
    }),
    generated: { web: [], ios: [], android: [] },
  };
}

export function testSpec(over: Partial<Spec> & { name: string }): Spec {
  return {
    kind: 'component',
    status: 'stable',
    platforms: ['web'],
    builtFrom: [],
    tokens: {},
    states: ['default'],
    implementations: {},
    fixtures: [],
    file: `specs/components/${over.name.toLowerCase()}.md`,
    ...over,
  };
}
