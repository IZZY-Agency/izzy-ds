import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { adapters } from '../../src/adapters/index.js';
import { defineAdapter, type Adapter } from '../../src/core/adapter.js';
import type { CheckUnitResult } from '../../src/core/types.js';

// Test input: a stub adapter with its own small schemas; none of these values are real tool data.
const stub = {
  platform: 'web' as const,
  optionsSchema: z.object({ flag: z.boolean() }),
  outputOptionsSchema: z.object({}),
  tokenOutput: { platform: 'web' as const, generate: async () => [] },
  detect: async () => ({ found: false, gaps: [] }),
  toolVersions: async () => ({ 'stub-tool': null }),
  run: async () => [] as CheckUnitResult[],
  tokenUsage: async () => ({}),
  dependencies: async () => null as Record<string, string[]> | null,
  scan: async () => ({ platform: 'web' as const, markdown: '', values: [], unsupported: [] }),
  installSteps: async () => [],
} satisfies Adapter<{ flag: boolean }>;

// Never called: tsc --noEmit enforces that a defined adapter fits the registry array.
export function registryAcceptsAdapters(): void {
  adapters.push(defineAdapter(stub));
}

describe('defineAdapter', () => {
  it('is the identity', () => {
    expect(defineAdapter(stub)).toBe(stub);
  });

  it('keeps the contract return types', () => {
    const a = defineAdapter(stub);
    expectTypeOf(a.run).returns.toEqualTypeOf<Promise<CheckUnitResult[]>>();
    expectTypeOf(a.dependencies).returns.toEqualTypeOf<Promise<Record<string, string[]> | null>>();
  });
});
