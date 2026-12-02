# web-react fixture

Test inputs for `test/adapters/web/eslint-run.slow.test.ts` (Plan 4 Task 6) and later Plan 4 tasks. None of it is real project code:
- `.izzy-ds/config.json`
- `src/App.tsx`
- `src/i18n/en.json`
- `eslint.config.js`
- `eslint-suppressions.json`
- `editor.eslint.config.js`: the kit's editor config alone (`test/adapters/web/eslint-editor.slow.test.ts`; this project has no
  eslint-config-next)

- `.storybook/main.ts`, `.storybook/preview.tsx`: the project's own Storybook (Plan 4 Task 13). The preview sets
  `parameters.a11y.test = 'error'`, declares the four izzy-ds globals in `initialGlobals`, and wraps every story in the
  kit decorator and a `FAKE DATA — test input` banner (`translate="no"`, white on `#b00020`).
- `.storybook/izzy-ds.decorator.tsx`: a byte copy of the kit's `templates/web/storybook/izzy-ds.decorator.tsx`.
- `src/components/Button.tsx`, `src/components/Button.stories.tsx`: `Default` passes addon-a11y; `Muted` fails its
  contrast rule (`#777777` on `#888888`) with nothing hiding it; `Disabled` fails it under
  `parameters: { a11y: { test: 'todo' } }`, with `// izzy-ds: contrast fix pending, test input` on the line above.
- `src/i18n/en-XA.json`: the pseudo-locale izzy-ds generates from `src/i18n/en.json`.
- `vite.config.ts`: the React plugin; Storybook's Vitest run extends it.
- `tokens-dist/css/themes.json`, `tokens-dist/registry.json`: what `izzy-ds build` would write for the test prefix `fx` (appearances
  dark and light, dark the default, light the projection), copied from `test/fixtures/web-static`.
- `specs/components/button.md`: the Button spec, states `default`, `muted` and `disabled` (the stories).

`storybook-static/` is the gallery `storybook build --test` writes (gitignored); `test/adapters/web/storybook.slow.test.ts`
builds it through the rendered stage.

`package.json` pins the project's own tools exactly, and `package-lock.json` locks them. Install with
`npm ci --prefix test/fixtures/web-react`. `node_modules` is gitignored.

- `eslint.config.js` is the project's own config. It turns on jsx-a11y `strict`, i18next `flat/recommended` and
  `no-console: error`. izzy-ds never loads it, so `no-console` is never reported.
- `eslint-suppressions.json` was written by the project's ESLint CLI
  (`node node_modules/eslint/bin/eslint.js --no-inline-config --suppress-rule jsx-a11y/alt-text src/App.tsx`). It
  suppresses all three `jsx-a11y/alt-text` violations izzy-ds sees, including the one behind the inline comment.
  ESLint reports every violation once a file has more than the suppressed count, so a smaller count would show
  nothing about suppressions. izzy-ds reports all three anyway.
- `src/App.tsx` line 11 carries `// eslint-disable-next-line jsx-a11y/alt-text -- decorative, test input`. izzy-ds
  reports the finding on line 12 anyway, with the marker and its reason.

## Expected findings

`runEslint` on `src/App.tsx`, with the packs `choosePacks` picks (`jsx-a11y`, `i18next`):

- Symbol: the nearest enclosing function or `const` name, else `(module)`.
- Snippet: the source line, trimmed.

| Line | Rule | Symbol | Snippet | Marker | Reason |
|---|---|---|---|---|---|
| 3 | web/eslint/jsx-a11y/alt-text | Logo | `return <img src="logo.svg" />;` | | |
| 7 | web/eslint/i18next/no-literal-string | SaveButton | `return <button>Save</button>;` | | |
| 12 | web/eslint/jsx-a11y/alt-text | Divider | `return <img src="divider.svg" />;` | eslint-disable-next-line | decorative, test input |
| 20 | web/eslint/jsx-a11y/alt-text | (module) | `return <img src="hero.svg" />;` | | |
