# web-tailwind (test input)

Test input for izzy-ds tests (Plan 4 Task 22, `test/adapters/web/tailwind-compile.test.ts`): a Tailwind 4 project whose
classes are compiled with the real `tailwindcss` 4.3.3 and judged. Nothing here is a real product, brand or page.

- `tokens/` is a copy of `test/fixtures/tokens/basic/tokens` (prefix `fx`). `tokens-dist/`, `DESIGN.md` and `specs/index.md`
  are written by `izzy-ds build` from it (`outputOptions.web.tailwind: true`); rebuild with
  `node ../../../dist/cli/index.js build` from this folder after a token-output change.
- `package.json` lists `tailwindcss` but installs nothing: Tailwind resolves from izzy-ds's own install, as the other
  source fixtures' tools do.
- `src/app/globals.css` is the Tailwind entry, as a Next.js app's `globals.css` is. Its `@utility my-pad` and `.card`
  hold a raw `padding: 13px` each (reported there by the source pass, not at their uses), and its `@source inline("p-px")`
  generates `p-px` by itself.
- `platforms.web.options.classHelpers` is `["sx"]`: `Helpers.tsx`'s `sx(…)` is read like `clsx`.
- `tokens/foundation/scale.tokens.json` adds, to the basic set, the test tokens `space.stack.{sm,lg}` (8px, 16px),
  `font-weight.{medium,bold}` (500, 700), `letter-spacing.{label,caps}` (0.8px, 1.6px) and `line-height.{body,heading}`
  (1.5, 1.2), so the off-scale suggestions have token utilities to name (`p-stack-lg`, `font-bold`, `tracking-label`,
  `leading-body`, …).
- `Scale.tsx` holds Tailwind default-scale classes, which the theme reset turns into nothing (`web/tailwind-off-scale`),
  beside plain class names (`card`, the CSS-module key `btn`), a token utility and an arbitrary value.

The classes are chosen so that every expectation holds with and without the W1 fixes stream's wider theme reset
(H1(a)): none of them is a theme-driven utility that the reset turns into nothing.

## Expected Tailwind findings

One row per class with a `web/tailwind-utility-value` finding: file, line, class. Written with the fixture, before the
implementation.

| File | Line | Class |
|---|---|---|
| `src/app/globals.css` | 4 | `p-px` |
| `src/components/Card.tsx` | 7 | `rounded-full` |
| `src/components/Card.tsx` | 7 | `border` |
| `src/components/Card.tsx` | 7 | `p-px` |
| `src/components/Card.tsx` | 7 | `leading-none` |
| `src/components/Card.tsx` | 7 | `duration-150` |
| `src/components/Card.tsx` | 7 | `transition` |
| `src/components/Card.tsx` | 9 | `md:p-px` |
| `src/components/Card.tsx` | 9 | `hover:p-px` |
| `src/components/Card.tsx` | 9 | `dark:p-px` |
| `src/components/Card.tsx` | 9 | `[&>*]:p-px` |
| `src/components/Card.tsx` | 10 | `text-[13px]/[20px]` |
| `src/components/Card.tsx` | 12 | `ring` |
| `src/components/Card.tsx` | 13 | `max-w-3xl` |
| `src/components/Card.tsx` | 13 | `container` |
| `src/components/Card.tsx` | 13 | `@md:max-w-3xl` |
| `src/components/Card.tsx` | 14 | `bg-action-primary/50` |
| `src/components/Card.tsx` | 16 | `p-px` |
| `src/components/Helpers.tsx` | 7 | `rounded-full` |
| `src/components/Helpers.tsx` | 8 | `p-px` |
| `src/components/Helpers.tsx` | 8 | `border` |
| `src/components/Helpers.tsx` | 14 | `leading-none` |
| `src/components/Helpers.tsx` | 14 | `duration-150` |
| `src/components/Helpers.tsx` | 15 | `ring` |
| `src/components/Helpers.tsx` | 15 | `p-px` |
| `src/components/Helpers.tsx` | 16 | `rounded-full` |
| `src/components/Helpers.tsx` | 17 | `container` |
| `src/components/Panel.vue` | 3 | `rounded-full` |
| `src/components/Panel.vue` | 3 | `p-px` |
| `src/components/Panel.vue` | 12 | `border` |
| `src/page.html` | 2 | `md:rounded-full` |
| `src/styles/button.module.css` | 5 | `rounded-full` |

A class may give several findings (one per raw declaration: `container` has one per breakpoint); the table lists each
class once. No other class gives one: the registry utilities (`p-inline-md`, `bg-action-primary`, `text-text-default`,
`rounded-control`, `shadow-raised`, `md:p-inline-md`, `max-w-inline-md`, all of `Tokens.tsx`), `p-[13px]` (left to
`web/tailwind-arbitrary-value`), `card` and `my-pad` (written in `globals.css`), and `cn`, `on`, and the other words
that aren't classes.

## Expected off-scale findings

One row per `web/tailwind-off-scale` finding: file, line, class, and the token utilities it suggests, nearest value
first (code-point order where the values can't be compared). Written with the test, before the implementation.

| File | Line | Class | Suggestions |
|---|---|---|---|
| `src/components/Scale.tsx` | 7 | `p-4` | `p-stack-lg, p-inline-md, p-stack-sm` |
| `src/components/Scale.tsx` | 7 | `font-semibold` | `font-bold, font-medium` |
| `src/components/Scale.tsx` | 7 | `tracking-tight` | `tracking-label, tracking-caps` |
| `src/components/Scale.tsx` | 7 | `leading-10` | `leading-body, leading-heading` |
| `src/components/Scale.tsx` | 7 | `md:p-4` | `md:p-stack-lg, md:p-inline-md, md:p-stack-sm` |

`card`, `btn`, `p-inline-md` and `p-[13px]` on line 8 give no off-scale finding (`p-[13px]` keeps its one
`web/tailwind-arbitrary-value`).

## Expected Tailwind units

| Unit | Outcome |
|---|---|
| `web:source:tailwind:src/app/globals.css` | fail |
| `web:source:tailwind:src/components/Card.tsx` | fail |
| `web:source:tailwind:src/components/Helpers.tsx` | fail |
| `web:source:tailwind:src/components/Panel.vue` | fail |
| `web:source:tailwind:src/components/Scale.tsx` | fail |
| `web:source:tailwind:src/components/Tokens.tsx` | pass |
| `web:source:tailwind:src/page.html` | fail |
| `web:source:tailwind:src/styles/button.module.css` | fail |
