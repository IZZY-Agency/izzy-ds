# web-tailwind-plugin (test input)

Test input for izzy-ds tests (Plan 4 Task 22, `test/adapters/web/tailwind-plugin.slow.test.ts`): a Tailwind 4 entry that
loads an installed plugin, `@plugin "@tailwindcss/typography"`, and one template that uses its `prose` class. Nothing
here is a real product, brand or page.

- Its own `package.json` and `package-lock.json` pin `tailwindcss` 4.3.3 and `@tailwindcss/typography` 0.5.20; install
  them with `npm ci --prefix test/fixtures/web-tailwind-plugin` (the CI `web` job does).
- `tokens/` is a copy of `test/fixtures/tokens/basic/tokens` (prefix `fx`); `tokens-dist/`, `DESIGN.md` and `specs/index.md`
  are written by `izzy-ds build` from it.
- Expected: `web:source:tailwind:src/Article.tsx` fails, every finding on `prose` (line 3): the plugin's raw values,
  judged because it loaded from `node_modules` under izzy-ds's tool boundary.
