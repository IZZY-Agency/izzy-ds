// The izzy-ds stylelint rule names and the built plugin file (Plan 4 Task 3). A leaf: importing it never loads
// stylelint, so the runner and the editor config can name the rules without bundling the plugin or stylelint.
import path from 'node:path';
import { packageRoot } from '../../../core/package-root.js';

export const RULES = {
  use: 'izzy-ds/registry-only',
  declaration: 'izzy-ds/no-raw-custom-property',
  redeclare: 'izzy-ds/registry-redeclared',
  variable: 'izzy-ds/no-raw-preprocessor-variable',
  apply: 'izzy-ds/tailwind-arbitrary-value',
  // the motion rules (unslop plan Task 3, motion-check.ts): they never read the registry, but run wherever `use` does
  transitionAll: 'izzy-ds/transition-all',
  layoutProperty: 'izzy-ds/animated-layout-property',
  hoverScale: 'izzy-ds/hover-scale',
} as const;

/**
 * The raws key (set to true) the kit's postcss-html syntax marks a `<style>` block's root with when the block is in a
 * language izzy-ds can't check; postcss-html records the block's lang in `root.source.lang`. Such a root is empty: its
 * text never reaches a parser.
 */
export const UNSUPPORTED_BLOCK = 'izzyDsUnsupportedLang';
export const unsupportedBlockMessage = (lang: string) => `unsupported <style lang="${lang}">; izzy-ds can't check it`;

/** How a finding on one Tailwind class names it: the message prefix of the template scanner and the `@apply` rules. */
export const classLabel = (token: string) => `Tailwind arbitrary value "${token}": `;
/** The class a finding's message names (classLabel), or null. A class never holds a space. */
export const labelledClass = (message: string): string | null => /^Tailwind arbitrary value "(\S+)": /.exec(message)?.[1] ?? null;

/** The built plugin file stylelint loads with import() (it can't load src/*.ts). */
export function pluginPath(): string {
  return path.join(packageRoot(), 'dist/web/stylelint-plugin.js');
}
