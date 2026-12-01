# web-install-react fixture

Test inputs for the web install steps (Plan 4 Task 15) and the cut A acceptance test
(`izzy-ds init`, then `build`, then `check`, on a new web project). None of it is real project code.

- `package.json` / `package-lock.json`: a React/Vite app at the versions `test/fixtures/web-react` uses. The lockfile is
  npm's own output for that manifest (`npm install --package-lock-only`).
- `src/i18n/en.json`: three strings copied byte for byte from izzy.agency `src/i18n/en.json` at `b078e5c`.
- `index.html`, `vite.config.ts`, `src/*.tsx`, `src/skip-link.css`: test inputs, so the source stage has files to check.
