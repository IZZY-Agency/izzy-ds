# web-adopt fixture

Test inputs for `test/adapters/web/scan.test.ts` (Plan 4 Task 14, the read-only adoption scan). None of it is a real
project, a real design system or a real brand. The two strings in `src/i18n/en.json` are reused from izzy.agency at
commit `b078e5c` (`src/i18n/en.json`), as the plan's global constraints require of example copy.

- `package.json` lists `astro` (the framework), `styled-components` (CSS-in-JS izzy-ds doesn't check, so `unsupported`)
  and `jest-axe` (an accessibility test package). Nothing is installed: there is no `node_modules`.
- `src/styles/tokens.css` keeps custom properties in `:root`, one per value kind; `--link` refers to another one and so
  has no raw value of its own.
- `src/styles/a.css` holds raw values, and exactly three declarations stylelint's `property-layout-mappings` flags:
  `margin-left: 13px`, `padding-right: 13px` and `width: 320px`. Two of them are physical margin/padding. A comment and a
  string that read like declarations are not declarations.
- `src/styles/theme.css` holds a Tailwind v4 `@theme` block.
- `src/components/Note.astro` declares a custom property and a raw `gap` in its `<style>` block.
- `.stylelintignore` and `eslint-suppressions.json` are existing suppressions and baselines the report names.
