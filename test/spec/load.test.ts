// All spec text and paths below are test inputs (fixtures derived from the design §6.2 example).
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('a symlinked specs subdirectory pointing outside the repo is a problem on the directory, and nothing in it is read', async () => {
    const root = await repo({ 'specs/patterns/form-row.md': FORM_ROW });
    const outside = await mkdtemp(path.join(tmpdir(), 'izzy-ds-test-outside-'));
    cleanup.push(outside);
    await writeFile(path.join(outside, 'evil.md'), BUTTON); // would parse as a valid spec if it were read
    await symlink(outside, path.join(root, 'specs/components'));
    const result = await loadSpecs(root);
    expect(result.specs.map((s) => s.name)).toEqual(['FormRow']);
    expect(result.problems).toEqual([{ file: 'specs/components', field: '(file)', message: 'resolves outside the repo' }]);
  });

  it('a dangling symlink says it cannot be resolved, not that it is outside the repo', async () => {
    const root = await repo({ 'specs/components/.keep': '' });
    await symlink(path.join(root, 'nowhere.md'), path.join(root, 'specs/components/dangling.md'));
    const result = await loadSpecs(root);
    expect(result.specs).toEqual([]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ file: 'specs/components/dangling.md', field: '(file)' });
    expect(result.problems[0]?.message).toContain('cannot be resolved');
    expect(result.problems[0]?.message).not.toBe('resolves outside the repo');
  });

  it('a symlink loop says it is a loop', async () => {
    const root = await repo({ 'specs/components/.keep': '' });
    await symlink(path.join(root, 'specs/components/b.md'), path.join(root, 'specs/components/a.md'));
    await symlink(path.join(root, 'specs/components/a.md'), path.join(root, 'specs/components/b.md'));
    const result = await loadSpecs(root);
    expect(result.problems.map((p) => p.file)).toEqual(['specs/components/a.md', 'specs/components/b.md']);
    expect(result.problems[0]?.message).toContain('symlink loop');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'an unreadable file (EACCES) is a problem with a stable message',
    async () => {
      const root = await repo({ 'specs/components/button.md': BUTTON, 'specs/components/locked.md': BUTTON });
      await chmod(path.join(root, 'specs/components/locked.md'), 0o000);
      const result = await loadSpecs(root);
      expect(result.specs.map((s) => s.name)).toEqual(['Button']);
      expect(result.problems).toEqual([
        { file: 'specs/components/locked.md', field: '(file)', message: 'unreadable (EACCES)' },
      ]);
    },
  );

  it('an error that is not per-file (EMFILE) rethrows instead of becoming a problem', async () => {
    const root = await repo({ 'specs/components/button.md': BUTTON });
    const fsp = fs.promises as unknown as { open: (...a: unknown[]) => Promise<unknown> };
    const real = fsp.open;
    const spy = vi.fn(async (p: unknown, ...rest: unknown[]) => {
      if (String(p).endsWith('button.md')) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
      return real(p, ...rest);
    });
    fsp.open = spy; // stands in for a descriptor-limit failure; syncBuiltinESMExports carries it to safe-fs
    syncBuiltinESMExports();
    try {
      await expect(loadSpecs(root)).rejects.toMatchObject({ code: 'EMFILE' });
      expect(spy).toHaveBeenCalled();
    } finally {
      fsp.open = real;
      syncBuiltinESMExports();
    }
  });

  it('sorts problems by file, then field, then line', async () => {
    const root = await repo({
      'specs/patterns/zed.md': 'no frontmatter\n',
      'specs/components/mid.md': 'no frontmatter\n',
      'specs/components/alpha.md': 'no frontmatter\n',
      'specs/patterns/form-row.md': FORM_ROW,
      'specs/components/form-row.md': FORM_ROW_AS_COMPONENT,
    });
    const result = await loadSpecs(root);
    expect(result.problems.map((p) => `${p.file}|${p.field}`)).toEqual([
      'specs/components/alpha.md|(frontmatter)',
      'specs/components/form-row.md|name',
      'specs/components/mid.md|(frontmatter)',
      'specs/patterns/zed.md|(frontmatter)',
    ]);
  });
});
