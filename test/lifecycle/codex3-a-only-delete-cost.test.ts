// Codex re-check 3 S1-10. Invariant under test: validating an `--only-delete=` value costs one path-rule check per named
// path (a repeat found through a set), never paths squared; counted, not timed. The paths are test inputs.
import { describe, expect, it } from 'vitest';
import { onlyDeleteArg, onlyDeleteProblem } from '../../src/lifecycle/plan/run.js';
import { countArrayScans } from '../helpers/array-scans.js';

const many = (n: number) => Array.from({ length: n }, (_, i) => `tokens-dist/web/f${i}.css`);
const value = (paths: string[]) => onlyDeleteArg(paths).slice('--only-delete='.length);

describe('--only-delete validation is linear (S1-10)', () => {
  it('20,000 distinct paths: one check each', () => {
    const work = { paths: 0 };
    expect(onlyDeleteProblem(value(many(20_000)), work)).toBeNull();
    expect(work.paths).toBe(20_000);
  });

  it('a repeat is still refused, at the repeat, and nothing past it is checked', () => {
    const paths = [...many(1000), 'tokens-dist/web/f3.css', ...many(10)];
    const work = { paths: 0 };
    expect(onlyDeleteProblem(value(paths), work)).toBe('--only-delete names kit-authored paths under tokens-dist/, each once, not "tokens-dist/web/f3.css"');
    expect(work.paths).toBe(1001);
  });

  it('a path outside tokens-dist/ or not kit-authored is refused', () => {
    expect(onlyDeleteProblem('src/a.ts')).toContain('not "src/a.ts"');
    expect(onlyDeleteProblem('')).toBeNull();
  });

  // Codex re-check 4 T1-12: the outer loop's count can't see a membership check that scans the paths per path; the
  // elements every array scan visits can
  it('no path is looked up by scanning the others: array scans visit O(paths) elements in all', async () => {
    for (const n of [1000, 4000]) {
      const { result, visited } = await countArrayScans(() => onlyDeleteProblem(value(many(n))));
      expect(result).toBeNull();
      expect(visited).toBeLessThanOrEqual(64 * n);
    }
  });
});
