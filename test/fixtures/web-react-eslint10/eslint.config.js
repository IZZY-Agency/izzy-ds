// Test input: the fixture project's own ESLint config (README.md). izzy-ds never loads it, because it runs ESLint with
// overrideConfigFile: true and its own packs, so the no-console rule here is never reported.
import jsxA11yX from 'eslint-plugin-jsx-a11y-x';
import pluginLingui from 'eslint-plugin-lingui';
import tseslint from 'typescript-eslint';

export default [
  { files: ['**/*.tsx'], languageOptions: { parser: tseslint.parser } },
  { files: ['**/*.tsx'], ...jsxA11yX.configs.strict },
  { files: ['**/*.tsx'], ...pluginLingui.configs['flat/recommended'] },
  { files: ['**/*.tsx'], rules: { 'no-console': 'error' } },
];
