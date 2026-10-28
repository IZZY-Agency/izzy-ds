// All spec text and paths below are test inputs (fixtures derived from the design §6.2 example).
import { readFileSync } from 'node:fs';
import { mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSpecs } from '../../src/spec/load.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const BUTTON = read('fixtures/specs/components/button.md');
const FORM_ROW = read('fixtures/specs/patterns/form-row.md');
// a component needs an a11y role, so the swapped copy gets one
const FORM_ROW_AS_COMPONENT = FORM_ROW.replace('izzy-ds/pattern@1', 'izzy-ds/component@1').replace('a11y:\n', 'a11y:\n  role: group\n');

const cleanup: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

describe('loadSpecs', () => {
  it('reads specs/components/*.md and specs/patterns/*.md sorted by name, and ignores specs/index.md and specs/foundations/', async () => {
    const root = await repo({
      'specs/components/button.md': BUTTON,
      'specs/patterns/form-row.md': FORM_ROW,
      'specs/index.md': '# not a spec\n',
      'specs/foundations/color.md': '# not a spec\n',
      'specs/components/notes.txt': 'ignored\n',
    });
    const result = await loadSpecs(root);
    expect(result.problems).toEqual([]);
    expect(result.specs.map((s) => s.name)).toEqual(['Button', 'FormRow']);
    expect(result.specs.map((s) => s.file)).toEqual(['specs/components/button.md', 'specs/patterns/form-row.md']);
  });

  it('a malformed spec becomes a problem with file, field and line, and the other specs still load', async () => {
    const root = await repo({
      'specs/components/button.md': BUTTON,
      'specs/components/broken.md': 'no frontmatter here\n',
    });
    const result = await loadSpecs(root);
    expect(result.specs.map((s) => s.name)).toEqual(['Button']);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ file: 'specs/components/broken.md', field: '(frontmatter)', line: 1 });
    expect(result.problems[0]?.message).toBeTruthy();
  });

  it("a pattern-format file under components/ is a problem with field 'spec'", async () => {
    const root = await repo({ 'specs/components/form-row.md': FORM_ROW });
    const result = await loadSpecs(root);
    expect(result.specs).toEqual([]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ file: 'specs/components/form-row.md', field: 'spec' });
  });

  it("a component-format file under patterns/ is a problem with field 'spec'", async () => {
    const root = await repo({ 'specs/patterns/button.md': BUTTON });
    const result = await loadSpecs(root);
    expect(result.specs).toEqual([]);
    expect(result.problems[0]).toMatchObject({ file: 'specs/patterns/button.md', field: 'spec' });
  });

  it("two files with the same name are both dropped, with one problem with field 'name' naming both files", async () => {
    const root = await repo({
      'specs/components/form-row.md': FORM_ROW_AS_COMPONENT,
      'specs/patterns/form-row.md': FORM_ROW,
      'specs/components/button.md': BUTTON,
    });
    const result = await loadSpecs(root);
    expect(result.specs.map((s) => s.name)).toEqual(['Button']);
    expect(result.problems).toHaveLength(1);
    const problem = result.problems[0];
    expect(problem).toMatchObject({ file: 'specs/components/form-row.md', field: 'name' });
    expect(problem?.message).toContain('specs/components/form-row.md');
    expect(problem?.message).toContain('specs/patterns/form-row.md');
  });

  it('a missing specs dir gives { specs: [], problems: [] }', async () => {
    const root = await repo({ 'README.md': 'x\n' });
    expect(await loadSpecs(root)).toEqual({ specs: [], problems: [] });
  });

  it("a spec file that is a symlink resolving outside the repo is a problem with field '(file)' and is never read", async () => {
    const root = await repo({ 'specs/components/.keep': '' });
    const outside = await mkdtemp(path.join(tmpdir(), 'izzy-ds-test-outside-'));
    cleanup.push(outside);
    await writeFile(path.join(outside, 'evil.md'), BUTTON); // would parse as a valid spec if it were read
    await symlink(path.join(outside, 'evil.md'), path.join(root, 'specs/components/evil.md'));
    const result = await loadSpecs(root);
    expect(result.specs).toEqual([]);
    expect(result.problems).toEqual([
      { file: 'specs/components/evil.md', field: '(file)', message: 'resolves outside the repo' },
    ]);
  });

  it("loadSpecs(root, '.izzy-ds/home/specs') returns Spec.file values that start with '.izzy-ds/home/specs/'", async () => {
    const root = await repo({
      '.izzy-ds/home/specs/components/button.md': BUTTON,
      '.izzy-ds/home/specs/patterns/form-row.md': FORM_ROW,
    });
    const result = await loadSpecs(root, '.izzy-ds/home/specs');
    expect(result.problems).toEqual([]);
    expect(result.specs).toHaveLength(2);
    for (const s of result.specs) expect(s.file.startsWith('.izzy-ds/home/specs/')).toBe(true);
  });
});

