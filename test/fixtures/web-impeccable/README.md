# web-impeccable fixture

Test inputs for `test/adapters/web/impeccable-run.test.ts` (Plan 4 Task 7). None of it is real project code or a real design system.

- `src/a.css` is one line with `color: #777`, `border-radius: 3px` and `font-family: Inter`, and an inline `impeccable-disable-line overused-font` marker.
- `DESIGN.md` declares colours, a radius scale and a typography scale that none of those values are in.
- `.impeccable/config.json` ignores `design-system-color` for `#777`, with the reason `test input`.
- The tests copy this folder to a temporary directory and replace the config to cover `ignoreRules`, `ignoreFiles` and entries without a reason.
