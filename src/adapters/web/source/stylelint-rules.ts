// The izzy-ds stylelint rule names and the built plugin file (Plan 4 Task 3). A leaf: importing it never loads
// stylelint, so the runner and the editor config can name the rules without bundling the plugin or stylelint.
import path from 'node:path';
import { packageRoot } from '../../../core/package-root.js';

export const RULES = {
  use: 'izzy-ds/registry-only',
  declaration: 'izzy-ds/no-raw-custom-property',
  redeclare: 'izzy-ds/no-token-redeclare',
  variable: 'izzy-ds/no-raw-preprocessor-variable',
} as const;

/** The built plugin file stylelint loads with import() (it can't load src/*.ts). */
export function pluginPath(): string {
  return path.join(packageRoot(), 'dist/web/stylelint-plugin.js');
}
