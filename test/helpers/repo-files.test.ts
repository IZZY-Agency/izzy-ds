import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { filesOfRepo } from './repo-files.js';
import { tempDir } from './temp.js';

// test input: a repository made up for this test
it('lists what the repository holds or could take in, and never walks into what git ignores', () => {
  const root = tempDir('izzy-ds-repo-files-');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env });
  const put = (f: string) => {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), '');
  };
  git('init', '-q');
  writeFileSync(path.join(root, '.gitignore'), 'node_modules\nheld.test.ts\n');
  for (const f of ['test/a.test.ts', 'test/held.test.ts', 'test/gone.test.ts', 'src/b.ts', 'test/fixtures/app/node_modules/dep/c.test.ts']) put(f);
  // an installed fixture's link to the package under test: back to the repository, which a recursive listing follows without end
  symlinkSync('../../../..', path.join(root, 'test/fixtures/app/node_modules/izzy-ds'), 'junction');
  git('add', '-f', '.gitignore', 'test/a.test.ts', 'test/held.test.ts', 'test/gone.test.ts', 'src/b.ts');
  rmSync(path.join(root, 'test/gone.test.ts'));
  put('test/new é.test.ts');
  // tracked, tracked though ignored, new; not the one taken away, nor what is installed
  expect(filesOfRepo('test', root)).toEqual(['test/a.test.ts', 'test/held.test.ts', 'test/new é.test.ts']);
});

it('is an error where git can list nothing, not an empty list', () => {
  expect(() => filesOfRepo('no-such-folder')).toThrow(/git lists no file under no-such-folder/);
});
