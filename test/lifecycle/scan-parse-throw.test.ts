import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAdoptionReport, runScan } from '../../src/lifecycle/adopt/scan.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// The YAML parser recurses per nesting level, so a deep enough input can throw a RangeError instead of returning
// errors. The real parser's depth guard hides that for the inputs a test can build, so this suite makes parseDocument
// throw exactly that error (a test double of the dependency, not data) and checks the scan survives it.
vi.mock('yaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('yaml')>();
  return {
    ...actual,
    parseDocument: (...args: Parameters<typeof actual.parseDocument>) => {
      if (String(args[0]).includes('test-input-overflow')) throw new RangeError('Maximum call stack size exceeded');
      return actual.parseDocument(...args);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('runScan when the YAML parser throws', () => {
  it('shows the frontmatter as unreadable instead of aborting the scan', async () => {
    const root = await makeRepo({ 'DESIGN.md': '---\nname: "x"\ncolors: test-input-overflow\n---\n' }); // test input
    roots.push(root);
    const scan = await runScan(root, []);
    expect(scan.design).toEqual({ present: true, values: [] });
    expect(scan.problems?.design?.kind).toBe('frontmatter');
    expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toContain("its frontmatter can't be read (it is nested too deep to parse); fix it by hand before --propose");
  });
});
