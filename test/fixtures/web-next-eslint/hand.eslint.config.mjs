// Test input: a config that registers jsx-a11y by hand (the package's module.exports), then the kit's editor config
// through withConfigs, which reuses that registration (README.md).
import jsxA11y from 'eslint-plugin-jsx-a11y';
import tseslint from 'typescript-eslint';
import { withConfigs } from 'izzy-ds/eslint/editor';

const hand = [
  { files: ['**/*.tsx'], languageOptions: { parser: tseslint.parser } },
  { files: ['**/*.tsx'], plugins: { 'jsx-a11y': jsxA11y }, rules: { 'jsx-a11y/anchor-is-valid': 'error' } },
];

export default [...hand, ...withConfigs(hand)];
