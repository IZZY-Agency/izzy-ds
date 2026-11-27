// Codex re-check 3 S1-10. Invariant under test: validating an `--only-delete=` value costs one path-rule check per named
// path (a repeat found through a set), never paths squared; counted, not timed. The paths are test inputs.
import { describe, expect, it } from 'vitest';
import { onlyDeleteArg, onlyDeleteProblem } from '../../src/lifecycle/plan/run.js';

const many = (n: number) => Array.from({ length: n }, (_, i) => `dist/web/f${i}.css`);
const value = (paths: string[]) => onlyDeleteArg(paths).slice('--only-delete='.length);

describe('--only-delete validation is linear (S1-10)', () => {
  it('20,000 distinct paths: one check each', () => {
    const work = { paths: 0 };
    expect(onlyDeleteProblem(value(many(20_000)), work)).toBeNull();
    expect(work.paths).toBe(20_000);
  });

  it('a repeat is still refused, at the repeat, and nothing past it is checked', () => {
    const paths = [...many(1000), 'dist/web/f3.css', ...many(10)];
    const work = { paths: 0 };
    expect(onlyDeleteProblem(value(paths), work)).toBe('--only-delete names kit-authored paths under dist/, each once, not "dist/web/f3.css"');
    expect(work.paths).toBe(1001);
  });

  it('a path outside dist/ or not kit-authored is refused', () => {
    expect(onlyDeleteProblem('src/a.ts')).toContain('not "src/a.ts"');
    expect(onlyDeleteProblem('')).toBeNull();
  });
});
