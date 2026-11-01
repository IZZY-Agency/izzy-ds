# unslop fixture

Test inputs for `test/repo/unslop-checklist.test.ts` (docs/plans/2026-11-01-unslop.md Task 5). None of it is real project code, real copy or a real design system, and none of it comes from unslop.

The slow test (`IZZY_DS_SLOW_TESTS=1`) runs the repo's impeccable, `impeccable detect --json --no-config --no-design-system`, on both files, and expects every impeccable rule that `skills/izzy-ds/unslop.md` cites among its findings. So a rule impeccable renames or drops fails the test, and the checklist can't cite a rule the detector doesn't have.

Each file holds the smallest construct that makes each rule fire on impeccable 4.7.0 (checked 2026-11-01), and nothing else fires:

- `probe.css`, read by impeccable's stylesheet scan:
  - `gradient-text`: a gradient background clipped to the text;
  - `overused-font`: `font-family: Inter`;
  - `codex-grid-background`: two 1px line gradients tiled at a fixed size (an advisory);
  - `bounce-easing`: a `cubic-bezier()` that overshoots (an advisory).
- `probe.html`, read by impeccable's page scan, which computes styles. Its stylesheet scan doesn't report the first two rules, so they are inline styles here:
  - `ai-color-palette`: a violet-to-blue gradient;
  - `dark-glow`: a coloured `box-shadow` with no offset;
  - `nested-cards`: a padded, rounded, shadowed box inside another one. With fewer than ten characters of text inside, it didn't fire;
  - `marketing-buzzword`: the phrase "Streamline your invoices".
