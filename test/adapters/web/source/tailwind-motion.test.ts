// PR #16 round 5, row 23: the motion rules build each class list once. Every site and declaration below is a test input.
import { describe, expect, it } from 'vitest';
import { classMotion, NO_UTILITIES } from '../../../../src/adapters/web/source/tailwind-motion.js';
import { judgeClasses } from '../../../../src/adapters/web/source/tailwind-judge.js';
import { indexRegistry } from '../../../../src/core/registry.js';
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

  // PR #16 round 6, row 2: a failure in the motion rules costs only their findings: the value rules still judge the file
  it("keeps the value rules' findings when the motion rules throw, and says why", () => {
    const site = { file: 'A.tsx', line: 1, column: 1, symbol: 'A', token: 'p-x', group: 't:0' } as ClassSite;
    Object.defineProperty(site, 'motion', { get: () => { throw new Error('test input: a motion rule failed'); } });
    const decl: CompiledDecl = { property: 'padding', value: '13px', important: false, context: '.p-x', chain: ['.p-x'] };
    const build = { entry: 'e.css', version: '4.3.3', byClass: new Map([['p-x', [decl]]]), inline: [], theme: new Map(), facts: { feeds: new Map(), aliases: new Map(), variables: new Map(), functions: new Set() }, resolved: [], unscanned: [], offScale: new Map() };
    const errors: string[] = [];
    const scope = { index: indexRegistry({ version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } } as never), feeds: new Map(), prefix: 'izzy' };
    const found = judgeClasses([site], build as never, scope as never, new Map(), [], NO_UTILITIES, (m) => errors.push(m));
    expect(found.map((f) => f.rule)).toEqual(['web/tailwind-utility-value']);
    expect(errors).toEqual(['test input: a motion rule failed']);
  });
});
