# web-install-react fixture

Test inputs for the web install steps (Plan 4 Task 15) and the cut A acceptance test
(`izzy-ds init`, then `build`, then `check`, on a new web project). None of it is real project code.

- `package.json` / `package-lock.json`: a React/Vite app at the versions `test/fixtures/web-react` uses. The lockfile is
  npm's own output for that manifest (`npm install --package-lock-only`).
- `src/i18n/en.json`: three strings copied byte for byte from izzy.agency `src/i18n/en.json` at `b078e5c`.
- `index.html`, `vite.config.ts`, `src/*.tsx`, `src/skip-link.css`: test inputs, so the source stage has files to check.
- `.gitignore`: the file `npm create vite` writes for the `react-ts` template, so the acceptance test meets the ignore
  rules a new Vite project really has. Copied byte for byte from `vitejs/vite`
  `packages/create-vite/template-react-ts/_gitignore` (create-vite renames it to `.gitignore`) on 2026-12-02, at `main`
  `6c68fe964263fcab977813252d9b9d1b8ef9aada` (the file last changed in `64b1595030be0500b1fbc31ec8e51d34951c6c11`).
