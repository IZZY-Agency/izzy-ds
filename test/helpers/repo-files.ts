// The files the repository holds, for the tests that read its own sources (test/repo). A recursive readdir follows
// links, and an installed fixture has one back to the repository (test/fixtures/web-react/node_modules/izzy-ds): the
// listing never ends and takes all the memory. Git knows what is the repository's and what is only installed or built.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * The files under `folder`, relative to `root` with `/`, sorted: every tracked one, ignored or not, and every new one git
 * doesn't ignore, so a test file counts before it is committed. A tracked file that is no longer there is left out.
 */
export function filesOfRepo(folder: string, root = process.cwd()): string[] {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', folder], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const files = listed.split('\0').filter((f) => f !== '' && existsSync(path.join(root, f)));
  if (files.length === 0) throw new Error(`git lists no file under ${folder}`);
  return files.sort();
}
