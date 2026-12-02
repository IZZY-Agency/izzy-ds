# web-install-astro fixture

Test inputs for the web install steps (Plan 4 Task 15) and the cut A acceptance test
(`izzy-ds init`, then `build`, then `check`, on a new web project). None of it is real project code.

- `package.json` / `package-lock.json`: an Astro app, `astro` at the version Plan 4 names (7.4.2). The lockfile is npm's
  own output for that manifest (`npm install --package-lock-only`).
- `astro.config.mjs`: `i18n.locales` is a literal array, as the install steps' `integrate` step expects.
- `src/i18n/en.json`: three strings copied byte for byte from izzy.agency `src/i18n/en.json` at `b078e5c`.
- `src/components/SkipLink.astro`: a test input, so the source stage has a markup file with a `<style>` block. Its label
  comes from the catalog of the page's locale (en.json where there is none), so the acceptance test's gallery renders it as
  it is and the pseudo-locale pass sees the generated catalog's text.
- `.gitignore`: the file `npm create astro` writes, so the acceptance test meets the ignore rules a new Astro project
  really has. Copied byte for byte from `withastro/astro` `examples/minimal/.gitignore` on 2026-12-02, at `main`
  `eb7aafa76108f4b2091a5cb4c25ca78f88b5ddb3` (the file last changed in `8db630c3b4ae972105e263c6a4f17fba7c03ec32`).
