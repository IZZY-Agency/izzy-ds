// The kit files a web project carries, as the install steps write them (Plan 4 Tasks 12 and 15). Paths are
// repo-relative POSIX. The Playwright runner's config and spec sit at the repo root under .izzy-ds/web/, beside
// .izzy-ds/config.json, whatever packageDir is (Global Constraints): the runner starts with cwd = <packageDir> and
// finds them by absolute path. Task 15 adds the files that tools outside izzy-ds load, under packageDir.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isRepoPath } from '../../core/safe-fs.js';
import { packageRoot } from '../../core/package-root.js';
import type { ProjectTraits } from './project.js';

const template = (name: string) => readFileSync(path.join(packageRoot(), 'templates/web', name), 'utf8');

/**
 * The web kit files, each with its contents from templates/web. `traits` and `packageDir` decide the files Task 15 adds
 * (the Storybook decorator, the editor configs); the runner's two files don't depend on them.
 */
export function kitWebFiles(traits: ProjectTraits, packageDir: string): { path: string; contents: string }[] {
  const files = [
    { path: '.izzy-ds/web/playwright.config.mjs', contents: template('playwright.config.mjs') },
    { path: '.izzy-ds/web/rendered.spec.mjs', contents: template('rendered.spec.mjs') },
  ];
  for (const f of files) if (!isRepoPath(f.path)) throw new Error(`kit file path ${f.path} is not repo-relative POSIX`);
  return files;
}
