# web-react-eslint8 fixture

Test inputs for `test/adapters/web/eslint-run.slow.test.ts` (Plan 4 Task 6): a React project on ESLint 8.57, whose
flat-config Node.js API izzy-ds reaches through `loadESLint({ useFlatConfig: true })`. None of it is real project code:
`src/App.jsx` is a test input. There is no TSX parser and no i18n library, so the only pack is `jsx-a11y`.

`package.json` pins the project's tools exactly, and `package-lock.json` locks them. Install with
`npm ci --prefix test/fixtures/web-react-eslint8`. `node_modules` is gitignored.

## Expected findings

Written with the fixture, before the test ran:

| Line | Rule | Symbol | Snippet | Marker | Reason |
|---|---|---|---|---|---|
| 3 | web/eslint/jsx-a11y/alt-text | Logo | `return <img src="logo.svg" />;` | | |
| 8 | web/eslint/jsx-a11y/alt-text | Divider | `return <img src="divider.svg" />;` | eslint-disable-next-line | decorative, test input |
