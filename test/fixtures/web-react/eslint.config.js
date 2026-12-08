// Test input: the fixture project's own ESLint config (README.md). izzy-ds never loads it, because it runs ESLint with
// overrideConfigFile: true and its own packs, so the no-console rule here is never reported.
import i18next from 'eslint-plugin-i18next';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import tseslint from 'typescript-eslint';

export default [
  { files: ['**/*.tsx'], languageOptions: { parser: tseslint.parser } },
  { files: ['**/*.tsx'], ...jsxA11y.flatConfigs.strict },
  { files: ['**/*.tsx'], ...i18next.configs['flat/recommended'] },
  { files: ['**/*.tsx'], rules: { 'no-console': 'error' } },
];
