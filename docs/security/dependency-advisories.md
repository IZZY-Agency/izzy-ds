# Dependency advisories

`npm audit` reports the advisories below against izzy-ds's pinned dependencies. We have accepted them, for the reasons given. Each entry says when to check it again.

Recorded 2026-10-28. Severities are GitHub's; we add no scores of our own.

**Who is affected.** In both cases the input comes from files in the repo: token files and `DESIGN.md` prose. Anyone who can open a pull request controls those files, not only the people who can commit. Their content is then evaluated by a maintainer who runs izzy-ds on a checked-out branch, and by shared CI, such as a pull request's CI run. So an acceptance can't rest on "only a committer can reach it, and only in their own build". Each entry below rests on a guard in izzy-ds instead.

## glob and minimatch: no fixed release in the range Style Dictionary accepts (moderate)

- **Advisories.** For glob: [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (abort signal bypass, fixed in glob 13.0.7, which the lock file now resolves), [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) (`ignore` patterns lack a brace-expansion limit) and [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) (absolute `ignore` pattern bypassed when `root` or `cwd` contains braces); the last two are fixed in glob 14.0.6. For minimatch: [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), fixed in minimatch 11.0.8.
- **What is affected.** `style-dictionary` 5.7.1 (and 5.8.0, the latest) depends on `@bundled-es-modules/glob` `^13.0.6-hotfix.0`, which depends on `glob` `^13.0.6`, which depends on `minimatch` `^10.2.2`. No glob 13.x is free of the two `ignore` advisories (the lock file is at the newest, 13.0.7) and no minimatch 10.x is free of GHSA-c859-jr93-m5j4, so a lock file update cannot reach a fixed version through those ranges. Only a Style Dictionary release that moves to glob 14.0.6 or later can.
- **Why an `overrides` entry can't fix it.** It would apply only to this repository's own install, not to a consumer's, and it would hide the finding here.
- **What izzy-ds passes to it.** Nothing that reaches glob. izzy-ds hands Style Dictionary in-memory tokens only (`src/tokens/style-dictionary.ts` sets no `source` or `include`), and Style Dictionary's single glob call (`lib/utils/combineJSON.js`) runs only for those two options, so glob is never called. It also never passes `ignore`, `signal`, `cwd` or `root`.
- **Exploitability.** None from repo content: the vulnerable functions are not reached.
- **Check again when** `style-dictionary` ships a release that depends on glob 14.0.6 or later.

## GHSA-gcqx-w48m-w2h4: deepmerge prototype poisoning (low)

- **Advisory.** [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4): "deepmerge mergeObject() allows prototype poisoning of returned objects". It affects deepmerge `>= 4.2.0, <= 4.3.1`. There is no fixed release; 4.3.1 is the latest. A crafted source object can put properties on the merged object's prototype.
- **What is affected.** `style-dictionary` 5.7.1 deep-merges its configuration through `@bundled-es-modules/deepmerge` 4.3.2. The ES module entry of that package, which Style Dictionary loads, has deepmerge 4.3.1 bundled into its own code.
- **Why an `overrides` entry can't fix it.** The vulnerable code is bundled into `@bundled-es-modules/deepmerge`, and no fixed deepmerge exists to override to.
- **What izzy-ds passes to it.** Token data reaches it. izzy-ds passes Style Dictionary the repo's own resolved tokens for one permutation at a time, inside the configuration that Style Dictionary deep-merges.
- **The guard this acceptance rests on.** `src/tokens/dtcg.ts` refuses `__proto__`, `constructor` and `prototype` as keys at any depth of a token document, including inside `$value` and `$extensions`, and as name segments. It refuses them when the file is read, before Style Dictionary sees the data. This is pinned by `test/tokens/dtcg.test.ts`, test "rejects __proto__, constructor and prototype keys anywhere, including inside $value and $extensions".
  - The Style Dictionary harness, `src/tokens/style-dictionary.ts`, checks again. It hands Style Dictionary only null-prototype copies, and it refuses an own `__proto__` key in any value. This is pinned by `test/tokens/style-dictionary.test.ts`, test "refuses an own __proto__ key in token data".
- **Exploitability.** With the guard in place, a pull request's token files can't carry the keys the advisory needs, so the merge can't be reached from repo content. Reaching it would take a change to izzy-ds's own code, and that is reviewed as code. If the guard failed, the impact would be prototype poisoning of objects in one izzy-ds process: a maintainer's local run or a CI job. Nothing is exposed to the network.
- **Check again when** deepmerge ships a release that fixes the advisory.
