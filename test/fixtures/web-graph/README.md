# web-graph fixture

Test inputs for `test/adapters/web/graph.test.ts` (Plan 4 Task 10). None of it is real project code.
`tsconfig.json` maps `@/*` to `src/*`. `src/a.ts` imports through it, plus `node:path` and `react` (both skipped).
`bad.ts` imports a missing relative file, `dyn.ts` a non-literal dynamic import, `glob-out.ts` and `glob-alt.ts`
`import.meta.glob` patterns that keep a `..` after normalising. `cycle-a.ts` and `cycle-b.ts` import each other.
`S.vue` has a `<style lang="scss">` that `@use`s `sass-vars` (the partial `_sass-vars.scss`).
`M.vue` has a plain `<style>` that imports `plain-only` and a `<style lang="scss">` that `@use`s `sass-vars`; only the scss block gets the Sass partial lookup.
`L.astro`, `SvScss.svelte`, `SvPlain.svelte` and `L.html` pin per-block style lang the way `M.vue` does.
Also `.storybook/preview-head.html` and `assets/*` (a png, svg, woff2, json) pin that non-code files map to an empty closure.
