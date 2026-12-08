// The kit files a web project carries, as the install steps write them (Plan 4 Tasks 12 and 15). Paths are
// repo-relative POSIX. The Playwright runner's config and spec sit at the repo root under .izzy-ds/web/, beside
// .izzy-ds/config.json, whatever packageDir is (Global Constraints): the runner starts with cwd = <packageDir> and
// finds them by absolute path. Task 15 adds the files that tools outside izzy-ds load, under packageDir, where they
// resolve their bare imports through <packageDir>/node_modules: the editor configs and the Storybook decorator.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isRepoPath } from '../../core/safe-fs.js';
import { packageRoot } from '../../core/package-root.js';
import type { ProjectTraits } from './project.js';
import { choosePacks } from './source/eslint-packs.js';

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
  const at = (p: string) => (packageDir === '.' ? p : path.posix.join(packageDir, p));
  files.push({ path: at('izzy-ds.stylelint.config.mjs'), contents: template('izzy-ds.stylelint.config.mjs') });
  if (choosePacks(traits).length > 0) files.push({ path: at('izzy-ds.eslint.config.mjs'), contents: template('izzy-ds.eslint.config.mjs') });
  // the decorator only: registering it in the project's preview is the developer's next step (install.ts, F06)
  if (traits.storybook !== null) files.push({ path: at('.storybook/izzy-ds.decorator.tsx'), contents: template('storybook/izzy-ds.decorator.tsx') });
  for (const f of files) if (!isRepoPath(f.path)) throw new Error(`kit file path ${f.path} is not repo-relative POSIX`);
  return files;
}
