// PR #16 round 5, row 23: the motion rules build each class list once. Every site and declaration below is a test input.
import { describe, expect, it } from 'vitest';
import { classMotion, NO_UTILITIES } from '../../../../src/adapters/web/source/tailwind-motion.js';
import { judgeClasses } from '../../../../src/adapters/web/source/tailwind-judge.js';
import { indexRegistry } from '../../../../src/core/registry.js';
import type { CompiledDecl } from '../../../../src/adapters/web/source/tailwind-compile.js';
import type { ClassSite } from '../../../../src/adapters/web/source/templates/index.js';
import { leastOf, logCost } from '../../../helpers/cpu.js';

describe('classMotion', () => {
  it('judges 40,000 classes of one list in linear time', async () => {
    const sites: ClassSite[] = Array.from({ length: 40_000 }, (_, i) => ({
      file: 'A.tsx', line: 1, column: i + 1, symbol: 'A', token: `c${i}`, group: 't:0', motion: { list: 't:0', part: 0 },
    }));
    const decl: CompiledDecl = { property: 'color', value: 'red', important: false, context: '.c', chain: ['.c'] };
    // in this thread's CPU time, the least of three (PR #16 round 15, row 7: test/helpers/cpu.ts)
    const m = await leastOf(() => classMotion(sites, () => [decl], () => 0, NO_UTILITIES));
    logCost('tailwind motion: 40,000 classes of one list', m);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 44 ms, this Mac's median 12; the bound is 2.5 times that,
    // rounded up (test/helpers/cpu.ts)
    expect(m.cpu).toBeLessThan(110);
    expect(m.value.size).toBe(0);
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

// PR #16 round 10, row 8: cycle detection reads every var() a slot's value names, fallbacks included, iteratively.
describe('classMotion, round 10', () => {
  it('a 2,000-slot chain whose fallbacks close a cycle is skipped, read in linear time', async () => {
    const site = (token: string, column: number): ClassSite => ({ file: 'A.tsx', line: 1, column, symbol: 'A', token, group: 't:0', motion: { list: 't:0', part: 0 } });
    const decl = (property: string, value: string): CompiledDecl => ({ property, value, important: false, context: '.x', chain: ['.x'] });
    const n = 2000;
    const decls = new Map<string, CompiledDecl[]>([['[transition:all_var(--s0)]', [decl('transition', 'all var(--s0)')]]]);
    // --s<i> is 1s unless --s<i+1> is set; the last one's fallback names --s0, closing the cycle
    for (let i = 0; i < n; i++) decls.set(`[--s${i}]`, [decl(`--s${i}`, i === n - 1 ? 'var(--none, var(--s0))' : `var(--s${i + 1}, 1s)`)]);
    const sites = [...decls.keys()].map((token, i) => site(token, i + 1));
    const ranks = new Map([...decls.keys()].map((token, i) => [token, i]));
    // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
    const m = await leastOf(() => classMotion(sites, (s) => decls.get(s.token) ?? [], (token) => ranks.get(token) ?? -1, NO_UTILITIES));
    logCost('tailwind motion: a 2,000-slot cycle', m);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 17.6 ms, this Mac's median 5; the bound is 2.5 times that,
    // rounded up (test/helpers/cpu.ts)
    expect(m.cpu).toBeLessThan(50);
    expect([...m.value.values()].flat()).toEqual([]);
    // the same chain, open: the hop budget skips it
    decls.set(`[--s${n - 1}]`, [decl(`--s${n - 1}`, '1s')]);
    expect([...classMotion(sites, (s) => decls.get(s.token) ?? [], (token) => ranks.get(token) ?? -1, NO_UTILITIES).values()].flat()).toEqual([]);
    // a short open chain is filled in: one finding
    const short = new Map<string, CompiledDecl[]>([['[transition:all_var(--s0)]', [decl('transition', 'all var(--s0)')]], ['[--s0]', [decl('--s0', 'var(--s1, 0s)')]], ['[--s1]', [decl('--s1', '1s')]]]);
    const shortSites = [...short.keys()].map((token, i) => site(token, i + 1));
    const shortRanks = new Map([...short.keys()].map((token, i) => [token, i]));
    expect([...classMotion(shortSites, (s) => short.get(s.token) ?? [], (token) => shortRanks.get(token) ?? -1, NO_UTILITIES).values()].flat().map((f) => f.rule)).toEqual(['web/transition-all']);
  });
});
