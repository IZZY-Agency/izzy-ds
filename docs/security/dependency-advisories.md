# Dependency advisories

`npm audit` reports the advisories below against izzy-ds's pinned dependencies. We have accepted them, for the reasons given. Each entry says when to check it again.

Recorded 2026-10-28. Severities are GitHub's; we add no scores of our own.

**Who is affected.** In both cases the input comes from files in the repo: token files and `DESIGN.md` prose. Anyone who can open a pull request controls those files, not only the people who can commit. Their content is then evaluated by a maintainer who runs izzy-ds on a checked-out branch, and by shared CI, such as a pull request's CI run. So an acceptance can't rest on "only a committer can reach it, and only in their own build". Each entry below rests on a guard in izzy-ds instead.

## GHSA-mrhx-c7xc-m3w5: zod memory exhaustion (high)

- **Advisory.** [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): "Zod can exhaust memory while validating oversized constrained collections". It affects zod `< 4.6.6`. An array schema with no length limit records an issue for every failing element, with no cap.
- **What is affected.** `@google/design.md` 0.4.0 bundles zod 3.25.76 into its own build. Bun bundles that code into `dist/index.js` and `dist/linter/index.js`. izzy-ds's own zod is 4.6.7, so it is not affected.
- **Why an `overrides` entry can't fix it.** The vulnerable code is copied into the package's bundle, not imported from `node_modules/zod`. An override would replace a copy of zod that the bundle never loads.
- **What izzy-ds passes to it.** Only the `DESIGN.md` content that izzy-ds generates goes to the linter (`lint()` from `@google/design.md/linter`). That content is a frontmatter that izzy-ds projects from the repo's tokens, followed by the repo's own `DESIGN.md` prose. Today nothing calls `lint()` yet: `src/tokens/tool-versions.ts` only locates the package to read its version.
- **Exploitability.** A pull request can make the generated `DESIGN.md` as large as it likes, through many tokens or long prose. Linting it could then exhaust the memory of a maintainer's machine or of the pull request's CI job. That is a denial of service of that run. Nothing is exposed to the network, and no data leaks.
- **The guard this acceptance needs.** Plan 1 Task 13, the `tokens-design-md` lint check, must cap the size of the content before it calls `lint()`, so content above the cap is never linted. Until that guard lands with Task 13, this acceptance covers only the current code, which never calls the linter.
- **Check again when** `@google/design.md` ships a build that bundles zod 4.6.6 or later.

## GHSA-gcqx-w48m-w2h4: deepmerge prototype poisoning (low)

- **Advisory.** [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4): "deepmerge mergeObject() allows prototype poisoning of returned objects". It affects deepmerge `>= 4.2.0, <= 4.3.1`. There is no fixed release; 4.3.1 is the latest. A crafted source object can put properties on the merged object's prototype.
- **What is affected.** `style-dictionary` 5.7.1 deep-merges its configuration through `@bundled-es-modules/deepmerge` 4.3.2. The ES module entry of that package, which Style Dictionary loads, has deepmerge 4.3.1 bundled into its own code.
- **Why an `overrides` entry can't fix it.** The vulnerable code is bundled into `@bundled-es-modules/deepmerge`, and no fixed deepmerge exists to override to.
- **What izzy-ds passes to it.** Token data reaches it. izzy-ds passes Style Dictionary the repo's own resolved tokens for one permutation at a time, inside the configuration that Style Dictionary deep-merges.
- **The guard this acceptance rests on.** `src/tokens/dtcg.ts` refuses `__proto__`, `constructor` and `prototype` as keys at any depth of a token document, including inside `$value` and `$extensions`, and as name segments. It refuses them when the file is read, before Style Dictionary sees the data. This is pinned by `test/tokens/dtcg.test.ts`, test "rejects __proto__, constructor and prototype keys anywhere, including inside $value and $extensions".
  - The Style Dictionary harness, `src/tokens/style-dictionary.ts`, checks again. It hands Style Dictionary only null-prototype copies, and it refuses an own `__proto__` key in any value. This is pinned by `test/tokens/style-dictionary.test.ts`, test "refuses an own __proto__ key in token data".
- **Exploitability.** With the guard in place, a pull request's token files can't carry the keys the advisory needs, so the merge can't be reached from repo content. Reaching it would take a change to izzy-ds's own code, and that is reviewed as code. If the guard failed, the impact would be prototype poisoning of objects in one izzy-ds process: a maintainer's local run or a CI job. Nothing is exposed to the network.
- **Check again when** deepmerge ships a release that fixes the advisory.
