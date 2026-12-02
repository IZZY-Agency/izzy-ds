# web-static fixture

Every file here is a test input (Plan 4 Task 11), not real data. Each rendered page carries the FAKE DATA banner.

- `serve.mjs`: a static server for `site/` on the port in `argv[2]`; it never answers `/never-answers`.
- `site/izzy-ds/states/index.json`: the states-route gallery index (Button: default, disabled).
- `site/<locale>/izzy-ds/states/Button/default`: pseudo text at `en-XA` (the hard-coded `Hard-coded test input`, a `translate="no"` span, the number 2026 and a bracket split across a tag); plain English at `en`.
  - At `en`, the looping-animation inputs (Task 12): a badge with `animation: pulse 2s infinite` (looping, not a live region), a spinner looping inside `role="status"` (exempt) and an entrance that runs three iterations (finite).
- `site/<locale>/izzy-ds/states/Button/disabled`: grey `#777` text on `#888` (low contrast, for axe).
- `site/<locale>/list/`: pseudo text at `en-XA`.
- `site/<locale>/unwired/`: plain English at every locale (never loads the pseudo locale).
- `site/<locale>/slow/` (Task 12, the per-test timeout): loads at once at `en`; at `en-XA` it holds an image from `/never-answers`, which `serve.mjs` accepts and never answers, so the page never finishes loading. No config route lists it; the timeout test adds it.
- `site/<locale>/busy/` (Task 12 round 3, the stop-signal test): a script keeps the page's main thread busy for 120 s, so the page never finishes loading and Playwright's runner waits in `page.goto` with no request in flight and nothing to write. No config route lists it; the stop-signal test adds it.
- `site/tokens.css`: two theme variables. The inline script on each page copies `theme`, `brand` and `dir` from the query onto `<html>`.
- `.izzy-ds/config.json`, `tokens-dist/registry.json`, `tokens-dist/css/themes.json`, `specs/components/button.md`: the project the pages belong to.
