# Dependency advisories

`npm audit` reports the advisories below against izzy-ds's pinned dependencies. We have accepted them, for the reasons given. Each entry says when to check it again.

Recorded 2026-10-28. Severities are GitHub's; we add no scores of our own.

## GHSA-mrhx-c7xc-m3w5: zod memory exhaustion (high)

- **Advisory.** [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): "Zod can exhaust memory while validating oversized constrained collections". It affects zod `< 4.6.6`.
- **What is affected.** `@google/design.md` 0.4.0 bundles zod 3.25.76 into its own build. Bun bundles that code into `dist/index.js` and `dist/linter/index.js`. izzy-ds's own zod is 4.6.7, so it is not affected.
- **Why an `overrides` entry can't fix it.** The vulnerable code is copied into the package's bundle, not imported from `node_modules/zod`. An override would replace a copy of zod that the bundle never loads.
- **What izzy-ds passes to it.** The `tokens-design-md` check runs the design.md linter (`@google/design.md/linter`) on the `DESIGN.md` content izzy-ds generates. That content comes from the repo's own tokens and its own `DESIGN.md` prose.
- **Exploitability.** To exhaust memory, someone has to commit oversized token data to the repo. Even then, it only affects their own local or CI run. Nothing is exposed to the network.
- **Check again when** `@google/design.md` ships a build that bundles zod 4.6.6 or later.

## GHSA-gcqx-w48m-w2h4: deepmerge prototype poisoning (low)

- **Advisory.** [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4): "deepmerge mergeObject() allows prototype poisoning of returned objects". It affects deepmerge `>= 4.2.0, <= 4.3.1`. There is no fixed release; 4.3.1 is the latest.
- **What is affected.** `style-dictionary` 5.7.1 deep-merges its configuration through `@bundled-es-modules/deepmerge` 4.3.2. The ES module entry of that package, which Style Dictionary loads, has deepmerge 4.3.1 bundled into its own code.
- **Why an `overrides` entry can't fix it.** The vulnerable code is bundled into `@bundled-es-modules/deepmerge`, and no fixed deepmerge exists to override to.
- **What izzy-ds passes to it.** Token data reaches it. izzy-ds passes Style Dictionary the repo's own resolved tokens for one permutation at a time, inside the configuration that Style Dictionary deep-merges.
- **Exploitability.** The impact is prototype poisoning of one object during a local build. Only someone who can commit to the repo can cause it, and only in their own build. Nothing is exposed to the network.
- **Check again when** deepmerge ships a release that fixes the advisory.
