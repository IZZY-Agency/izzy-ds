# web-react-eslint10 fixture

Test inputs for `test/adapters/web/eslint-run.slow.test.ts` (Plan 4 Task 6). This is the ESLint 10 + Lingui counterpart of
`web-react`. None of it is real project code:
- `.izzy-ds/config.json`
- `src/App.tsx`
- `eslint.config.js`
- `eslint-suppressions.json`

`package.json` pins the project's own tools exactly, and `package-lock.json` locks them. Install with
`npm ci --prefix test/fixtures/web-react-eslint10`. `node_modules` is gitignored.

- `eslint.config.js` is the project's own config. It turns on jsx-a11y-x `strict`, Lingui `flat/recommended` (which
  leaves `no-unlocalized-strings` off) and `no-console: error`. izzy-ds never loads it.
- `eslint-suppressions.json` was written by the project's ESLint 10 CLI
  (`node node_modules/eslint/bin/eslint.js --no-inline-config --suppress-rule jsx-a11y-x/alt-text src/App.tsx`). It
  suppresses all three `jsx-a11y-x/alt-text` violations izzy-ds sees. ESLint reports every violation once a file has
  more than the suppressed count, so a smaller count would show nothing. ESLint 10's Node.js API can apply the file
  (`applySuppressions`). izzy-ds turns that off and reports the violations anyway.
- `src/App.tsx` line 11 carries `// eslint-disable-next-line jsx-a11y-x/alt-text -- decorative, test input`. izzy-ds
  reports the finding on line 12 anyway, with the marker and its reason.

## Expected findings

`runEslint` on `src/App.tsx`, with the packs `choosePacks` picks (`jsx-a11y-x`, `lingui`). Line 16's
`console.log('test input')` is not reported: the kit's `no-unlocalized-strings` options ignore `console.*`.

| Line | Rule | Symbol | Snippet | Marker | Reason |
|---|---|---|---|---|---|
| 3 | web/eslint/jsx-a11y-x/alt-text | Logo | `return <img src="logo.svg" />;` | | |
| 7 | web/eslint/lingui/no-unlocalized-strings | SaveButton | `return <button>Save</button>;` | | |
| 12 | web/eslint/jsx-a11y-x/alt-text | Divider | `return <img src="divider.svg" />;` | eslint-disable-next-line | decorative, test input |
| 20 | web/eslint/jsx-a11y-x/alt-text | (module) | `return <img src="hero.svg" />;` | | |
