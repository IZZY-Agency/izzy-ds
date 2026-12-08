# web-templates fixture

Test inputs for `test/adapters/web/templates.test.ts` (Plan 4 Task 5). None of it is real project code.
Every line is a labelled test input; the line numbers below are asserted by the test.

| File | Line | Expected finding |
|---|---|---|
| `Button.tsx` | 10 | `web/registry-only` (`13px`) |
| `Button.tsx` | 11 | `web/registry-only` (const `gap = 13`) |
| `Button.tsx` | 12, 13 | none (token var; template ending in `%`) |
| `Button.tsx` | 14 | `web/style-dynamic-value` |
| `Button.tsx` | 15 | two `web/tailwind-arbitrary-value` (`p-[13px]`, `bg-[#777]`) |
| `Button.tsx` | 16 | one `web/tailwind-arbitrary-value` (`rounded-[3px]` in `cn()`) |
| `Card.jsx` | all | none |
| `Page.astro` | 5 | `web/registry-only` (`7px`) and `web/tailwind-arbitrary-value` (`class:list`) |
| `Nav.vue` | 5 | `web/registry-only` (`13px`) |
| `Item.svelte` | 4 | `web/registry-only` (`#777`) |
| `page.html` | 3 | `web/tailwind-arbitrary-value` (`p-[13px]`) |
