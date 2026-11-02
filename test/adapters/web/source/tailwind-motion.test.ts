// PR #16 round 5, row 23: the motion rules build each class list once. Every site and declaration below is a test input.
import { describe, expect, it } from 'vitest';
import { classMotion, NO_UTILITIES } from '../../../../src/adapters/web/source/tailwind-motion.js';
import type { CompiledDecl } from '../../../../src/adapters/web/source/tailwind-compile.js';
import type { ClassSite } from '../../../../src/adapters/web/source/templates/index.js';

describe('classMotion', () => {
  it('judges 40,000 classes of one list in under 500 ms', () => {
    const sites: ClassSite[] = Array.from({ length: 40_000 }, (_, i) => ({
      file: 'A.tsx', line: 1, column: i + 1, symbol: 'A', token: `c${i}`, group: 't:0', motion: { list: 't:0', part: 0 },
    }));
    const decl: CompiledDecl = { property: 'color', value: 'red', important: false, context: '.c', chain: ['.c'] };
    const start = performance.now();
    const found = classMotion(sites, () => [decl], () => 0, NO_UTILITIES);
    expect(performance.now() - start).toBeLessThan(500);
    expect(found.size).toBe(0);
  });
});
