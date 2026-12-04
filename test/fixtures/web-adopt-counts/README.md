# web-adopt-counts fixture

Test inputs for `test/adapters/web/scan-counts.test.ts` (PR #44 review 1, S20). None of it is a real project. Every
figure below was counted by hand from the files before the scan ran; the test reads these tables and compares the
scan's figures against them.

- `src/styles/dupes.css`: one line holding `margin-left` twice and `padding-right` once.
- `src/styles/page.css`: two distinct `@page` rules: physical margin/padding by name, never layout-mapping findings.
- `src/styles/values.css`: physical property names in `transition`, `will-change` and `transition-property` values.
- `src/styles/crlf.css` (CRLF) and `src/styles/cr.css` (lone CR): each declaration is on line 3.
- `src/components/Old.astro`: a commented-out `<style>` (counts nothing) and a real one.
- `.gitattributes` keeps the CR and CRLF files' bytes as written.

## Physical margin/padding, per file (total 9)

| File | Declarations |
| --- | --- |
| src/components/Old.astro | 1 |
| src/styles/cr.css | 1 |
| src/styles/crlf.css | 1 |
| src/styles/dupes.css | 3 |
| src/styles/page.css | 3 |

## Layout-mapping findings, per property (total 11)

| Property | Findings |
| --- | --- |
| height | 1 |
| left | 1 |
| margin-left | 3 |
| margin-right | 2 |
| padding-left | 1 |
| padding-right | 1 |
| top | 1 |
| width | 1 |

## Lines

| File | Value | Line |
| --- | --- | --- |
| src/styles/crlf.css | 4px | 3 |
| src/styles/cr.css | 5px | 3 |
| src/components/Old.astro | 6px | 7 |
