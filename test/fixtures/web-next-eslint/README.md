# web-next-eslint fixture

Test inputs for `test/adapters/web/eslint-editor.slow.test.ts` (W1 Next.js run, M2: `izzy-ds/eslint/editor` spread
after `eslint-config-next` failed with `Cannot redefine plugin "jsx-a11y"`). None of it is real project code:
- `src/Page.tsx`: one `<img>` without `alt`.
- `eslint.config.mjs`: create-next-app 16.4.3's config (`eslint-config-next/core-web-vitals` and `/typescript`) with
  `...izzyDs` after it.
- `hand.eslint.config.mjs`: jsx-a11y registered by hand, then `...withConfigs(hand)`.
- `alone.eslint.config.mjs`: the kit's editor config alone, with eslint-config-next installed but unused.

`package.json` pins the project's own tools exactly, and `package-lock.json` locks them. `next` and `react-dom` are
there because eslint-config-next 16.4.3's parser loads `next/dist/compiled/babel/eslint-parser` (without `next` it
fails with `Cannot find module`; `next` isn't one of its peerDependencies). Install with
`npm ci --omit=optional --prefix test/fixtures/web-next-eslint`: that leaves out next's SWC binaries, which ESLint never
loads (about 330 MB installed instead of 444 MB). `node_modules` is gitignored. There is no `.izzy-ds/config.json`: the
editor config falls back to `packageDir` `.` (editor-root.ts).

ESLint compares plugins by identity, and eslint-config-next registers its own wrapper of eslint-plugin-jsx-a11y
(`_interop_require_wildcard`), not the package's `module.exports` nor the object the package's own flat configs hold.
So the editor config reuses the plugin objects eslint-config-next registers, and `withConfigs` reuses whatever earlier
configs register.

## Expected findings

`node node_modules/eslint/bin/eslint.js --config <config> src/Page.tsx`, run here, exits 1 with
`jsx-a11y/alt-text` on line 3 for each of the three configs.
