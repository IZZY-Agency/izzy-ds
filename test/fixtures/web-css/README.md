# web-css fixture

Test inputs for `test/adapters/web/stylelint-run.test.ts` (Plan 4 Task 4). None of it is real project code:
`.izzy-ds/config.json`, `dist/registry.json` (prefix `fx`, two tokens) and every file under `src/` are test inputs.

- `.stylelintignore` lists `src/a.css`. The kit runs stylelint with its own empty ignore file, so it has no effect.
- `src/a.css` declares `--gap: 13px`; `src/b.scss` uses it in `padding`. The feed crosses files.
- `src/b.scss` and `src/c.less` use syntax plain CSS rejects (a `//` comment inside a rule; a Less mixin call), so they
  parse only through postcss-scss and postcss-less.
- `src/Page.astro` hides a style attribute behind `<!-- postcss-ignore -->`; `src/Item.svelte` hides one between
  `<!-- postcss-disable -->` and `<!-- postcss-enable -->`. Both are still linted and reported, with the marker.
- `src/broken.css` has an unclosed block. It ends in `failed`, with no findings.

## Expected findings

Written with the fixture, before the runner (Plan 4 Task 4, Step 1), and not edited after. The test compares the
whole multiset of rows (file, line, rule, symbol, snippet, marker, reason) with what `runStylelint` returns for every
file under `src/`.

- Symbol: the enclosing rules and at-rules, outermost first, joined by ` > `; a style attribute is `<tag>[style]`.
- Snippet: the declaration text.
- Marker and Reason: `suppression.marker` and `suppression.reason`; empty when the finding has none.
- `scale-unlimited/declaration-strict-value` ignores the allowed keywords and the allowed units (`50%` for a size).

| File | Line | Rule | Symbol | Snippet | Marker | Reason |
|---|---|---|---|---|---|---|
| src/a.css | 3 | web/no-raw-custom-property | `:root` | `--gap: 13px` | | |
| src/a.css | 7 | web/stylelint/scale-unlimited/declaration-strict-value | `.card > .title` | `padding-left: 13px` | | |
| src/a.css | 7 | web/stylelint/declaration-property-unit-allowed-list | `.card > .title` | `padding-left: 13px` | | |
| src/a.css | 7 | web/stylelint/property-layout-mappings | `.card > .title` | `padding-left: 13px` | | |
| src/a.css | 7 | web/registry-only | `.card > .title` | `padding-left: 13px` | | |
| src/a.css | 9 | web/stylelint/scale-unlimited/declaration-strict-value | `.card > .title` | `color: #777` | | |
| src/a.css | 9 | web/stylelint/color-no-hex | `.card > .title` | `color: #777` | stylelint-disable-next-line | test input |
| src/a.css | 9 | web/registry-only | `.card > .title` | `color: #777` | | |
| src/b.scss | 6 | web/registry-only | `.card > .body` | `padding: var(--gap)` | | |
| src/c.less | 7 | web/stylelint/property-layout-mappings | `.chip` | `margin-right: auto` | | |
| src/Page.astro | 6 | web/stylelint/scale-unlimited/declaration-strict-value | `p[style]` | `color:#777` | postcss-ignore | |
| src/Page.astro | 6 | web/stylelint/color-no-hex | `p[style]` | `color:#777` | postcss-ignore | |
| src/Page.astro | 6 | web/registry-only | `p[style]` | `color:#777` | postcss-ignore | |
| src/Page.astro | 9 | web/stylelint/property-layout-mappings | `.title` | `margin-left: auto` | | |
| src/Card.vue | 7 | web/stylelint/value-keyword-layout-mappings | `.card` | `text-align: left` | | |
| src/Item.svelte | 3 | web/stylelint/scale-unlimited/declaration-strict-value | `li[style]` | `color: #777` | postcss-disable | |
| src/Item.svelte | 3 | web/stylelint/color-no-hex | `li[style]` | `color: #777` | postcss-disable | |
| src/Item.svelte | 3 | web/registry-only | `li[style]` | `color: #777` | postcss-disable | |
| src/Item.svelte | 7 | web/stylelint/property-layout-mappings | `li` | `width: 50%` | | |
| src/page.html | 6 | web/stylelint/scale-unlimited/declaration-strict-value | `.note` | `inline-size: 50vw` | | |
| src/page.html | 6 | web/stylelint/declaration-property-unit-allowed-list | `.note` | `inline-size: 50vw` | | |
| src/page.html | 6 | web/stylelint/unit-layout-mappings | `.note` | `inline-size: 50vw` | | |
| src/page.html | 6 | web/registry-only | `.note` | `inline-size: 50vw` | | |

## Expected failures

| File |
|---|
| src/broken.css |
