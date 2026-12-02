# web-source fixture

Test inputs for `test/adapters/web/run-source.test.ts` and `test/adapters/web/usage.test.ts` (Plan 4 Task 9). None of it is real project code, a real registry or a real design system. The one exception is `footer.copyright` in `src/i18n/en.json`, which is reused from izzy.agency, as in the web-pseudo fixture.

- `.izzy-ds/config.json` is a home with prefix `izzy`.
  - `source` is `src/**/*` and `tokens-dist/css/**`.
  - `generated` is `src/i18n/*-XA.json`.
  - There is one catalog, `src/i18n/{locale}.json`. The pseudo-locale is `en-XA`.
- `tokens-dist/registry.json` holds four tokens.
  - `color.surface.page` has the alias `--bg`.
  - `generated.web` lists `tokens-dist/css/tokens.css` and `tokens-dist/css/themes.json`.
- `tokens-dist/css/tokens.css` stands in for the generated token output. Its raw values are exempt because the config's generators write it (a home whose `outputs` lists web), so it gets no source units. The registry's `generated.web` list is not what exempts it.
- `tokens-dist/css/themes.json` maps the Tailwind theme variable `--color-surface-raised` to `color.surface.raised`.
- `DESIGN.md` declares colours, a radius and a typography scale. `Inter` is not among its fonts.
- Labelled violations:
  - `src/gap.css` declares `--gap: 13px`. `src/b.css` uses `var(--gap)` in `padding`, so `gap.css` gets `web/no-raw-custom-property` (feeds collected across the run). `b.css` gets `web/registry-only`, because `--gap` is not a registry token.
  - `src/Card.vue` declares `--gap: var(--izzy-space-inline-md)` in its own `<style>` and uses `:style="{ padding: 'var(--gap)' }"`. With the file's own locals the style site passes.
  - `src/Button.tsx` uses the Tailwind arbitrary value `p-[13px]`, which gives `web/tailwind-arbitrary-value`.
  - `src/notes.ts` holds the CSS string `font-family: Inter`. impeccable reads it as `overused-font` and `design-system-font`.
  - `src/main.scss` loops over `spacing.$steps` (`13px`, from `src/_spacing.scss`) with `@each`. The raw value reaches `padding` only in the compiled CSS, so `main.scss` gets a compiled `web/registry-only` finding. `_spacing.scss` passes.
  - `src/legacy.sass` and `src/legacy.styl` use syntaxes izzy-ds can't check. Each is an `error`, never a silent skip.
  - `src/i18n/en-XA.json` is stale: it holds the source text, not the pseudo-locale.
- Clean copy: `src/i18n/en.json` has no emoji and no exclamation mark (`©` is not an emoji), so its copy unit passes. `src/i18n/en-XA.json` is the pseudo-locale, which the copy check never reads.
- Clean files: `src/a.css`, `src/panel.html` (the alias `--bg` and the class `bg-surface-raised`) and `src/util.ts`.

## Expected units

What `runSource` gives with `scope: { all: true }`. Written with the fixture, before the implementation.

| Unit | Outcome |
|---|---|
| `web:source:copy:src/i18n/en.json` | pass |
| `web:source:impeccable:src/_spacing.scss` | pass |
| `web:source:impeccable:src/a.css` | pass |
| `web:source:impeccable:src/b.css` | pass |
| `web:source:impeccable:src/Button.tsx` | pass |
| `web:source:impeccable:src/Card.vue` | pass |
| `web:source:impeccable:src/gap.css` | pass |
| `web:source:impeccable:src/legacy.sass` | pass |
| `web:source:impeccable:src/legacy.styl` | pass |
| `web:source:impeccable:src/main.scss` | pass |
| `web:source:impeccable:src/notes.ts` | fail |
| `web:source:impeccable:src/panel.html` | pass |
| `web:source:impeccable:src/util.ts` | pass |
| `web:source:pseudo-locale:src/i18n/en-XA.json` | fail |
| `web:source:stylelint:src/_spacing.scss` | pass |
| `web:source:stylelint:src/a.css` | pass |
| `web:source:stylelint:src/b.css` | fail |
| `web:source:stylelint:src/Card.vue` | pass |
| `web:source:stylelint:src/gap.css` | fail |
| `web:source:stylelint:src/legacy.sass` | error |
| `web:source:stylelint:src/legacy.styl` | error |
| `web:source:stylelint:src/main.scss` | fail |
| `web:source:stylelint:src/panel.html` | pass |
| `web:source:templates:src/Button.tsx` | fail |
| `web:source:templates:src/Card.vue` | pass |
| `web:source:templates:src/notes.ts` | pass |
| `web:source:templates:src/panel.html` | pass |
| `web:source:templates:src/util.ts` | pass |

No ESLint is installed where this fixture resolves packages, so no ESLint pack applies and there are no `web:source:eslint:*` units. `DESIGN.md` is present, so there is no `web:source:design-md` unit.
