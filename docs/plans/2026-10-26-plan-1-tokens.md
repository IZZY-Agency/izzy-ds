# Plan 1 — Token engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load and validate the DTCG 2025.10 token source and its Resolver document, resolve every brand × appearance permutation, and generate the registry, the DESIGN.md projection and its sidecar. Plan 1 also ships the shared Style Dictionary harness, the `izzy-ds build` command, and the token core checks (freshness, expected output, contrast, DESIGN.md lint and round trip).

**Architecture:** `src/tokens/` reads `izzy-ds.resolver.json` from the tokens dir (Plan 0 `homeLayout(config).tokens`: `tokens/` in a home, `.izzy-ds/home/tokens/` in a consumer) under a fixed izzy-ds profile of the Resolver module. It merges sources per permutation and resolves aliases itself, producing Plan 0's `ResolvedSet`. Everything downstream is a pure function of that set: the registry, the DESIGN.md projection, and the platform outputs that Plans 4–6 produce through `Adapter.tokenOutput` and the harness in `src/tokens/style-dictionary.ts`. One `tokens` generator and the core checks are listed in Plan 0's `generators` and `coreChecks` array literals, which import them. `src/build/` runs the registered generators for the repo's role (Plan 0 `Generator.roles`) in two phases: generate everything in memory, then write. Freshness reuses the first phase.

**Tech Stack:** Plan 0's stack (Node ≥ 22.20, TypeScript 7.0.2, Vitest 5.0.5, zod 4.6.7, commander 15.0.0, yaml 2.9.1), plus style-dictionary 5.7.1, @google/design.md 0.4.0 and colorjs.io 0.7.1.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md` (§5.1–5.5, §7.1 stages 1–2, §9.6). Shared names and types: `docs/plans/2026-10-26-plan-0-foundations.md`.

## Global Constraints

- Plan 0's Global Constraints apply unchanged. In particular, every write goes through `src/core/safe-fs.ts`, every stored path is repo-relative POSIX, and exit codes are `0`, `1` or `2`.
- Plan 0's names and types (`ResolvedSet`, `ResolvedToken`, `Permutation`, `GeneratedFile`, `PlatformTokenOutput`, `Generator`, `CoreCheck`, `Registry`, `platformNames`, `assertNoCollisions`, `designMdName`, `designMdSection`, `NameCollisionError`, `REGISTRY_PATH`, `loadRegistry`, `yamlScalar`, `cssIdent`, `compareTools`, `loadCompat`, `homeLayout`, `HomeLayout`, `Adapter`, `ConfigError`, `UnsafePathError`) are consumed as is. They are never redefined, renamed or re-exported under another name.
- Plan 0's error constructors are used exactly as Plan 0 defines them: `new ConfigError(field: string, message: string)`, `new NameCollisionError(names: [string, string], platform: Platform | 'design-md', message?: string)`, `new UnsafePathError(path: string, message?: string)` and `new EscapeError(message: string)`. Plan 1 constructs `ConfigError` (Task 9) and `NameCollisionError` (Tasks 6 and 7), and never the other two.
- Registries follow Plan 0's rule: a plan lists its items by editing the array literal in the registry file, and that file imports them. Importing a Plan 1 module never registers anything, and no Plan 1 module imports a registry file it is listed in, so there is no import cycle.
  - `src/core/token-resolvers.ts` lists `tokenSourceResolver` (Task 3).
  - `src/build/generators.ts` lists `tokensGenerator` (Task 9).
  - `src/check/core-checks.ts` lists `tokenSourceCheck` and `freshnessCheck` (Task 10), `expectedOutputCheck` (Task 11), `contrastCheck` (Task 12) and `designMdCheck` (Task 13).
  - Each of those tasks has a test that imports the registry file and asserts it contains that task's own exported item. No test counts a registry's entries.
- New dependencies, pinned exactly: `style-dictionary` 5.7.1, `@google/design.md` 0.4.0, `colorjs.io` 0.7.1, all in `dependencies`, which tsdown leaves external (verified via Context7, `/rolldown/tsdown`).
  - 5.7.1 was published 2026-10-24T13:47Z. This machine sets `min-release-age = 3`, so `npm install` resolves it from 2026-10-27T13:48Z.
  - Never override that setting. 5.7.1 differs from 5.7.0 only by a prototype-pollution fix in `convertTokenData` (GHSA-m4pr-rgwp), so the API facts below were probed on 5.7.0.
- DTCG: Format Module 2025.10 and Resolver Module 2025.10. The resolver's `version` must be exactly `"2025.10"`.
- Token names match `^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$` (Plan 0 `isValidTokenName`).
  - The segments `constructor` and `prototype` are reserved and rejected. Verified on Style Dictionary 5.7.0: a token under a `constructor` segment is silently dropped from every output.
  - Semantic and component tokens need at least two segments.
- Every token has a tier, from its own or its nearest ancestor group's `$extensions["agency.izzy.ds"].tier`: `"primitive"`, `"semantic"` or `"component"`. This extension key is exported as `TOKEN_EXTENSION`.
- Kit-defined token-side files, all project-owned and all with `"version": 1`:
  - `tokens/tests/*.json`, the expected-output tests
  - `tokens/contrast.json`, the text/surface pairs
  - `tokens/aliases.json`, the project aliases
- The resolver document `tokens/izzy-ds.resolver.json` is kit-defined and project-owned as well, but its `version` is `"2025.10"`, as the DTCG bullet above says.
- Generated paths owned by Plan 1:
  - `tokens-dist/registry.json` (Plan 0 `REGISTRY_PATH`)
  - `tokens-dist/css/aliases.css`
  - `DESIGN.md` (frontmatter only; the prose body is preserved byte-for-byte)
  - `.impeccable/design.json`: its header (`schemaVersion`, `title`) and `extensions` only. `components`, `narrative` and any other top-level key are project-owned and preserved, and freshness ignores them (spec §9.3).
- Platform token outputs from Plans 4–6 must live under `tokens-dist/`.
- The `tokens/` and `tokens-dist/` paths above are home paths. Plan 0 `homeLayout(config)` owns the roots that differ by role (`tokens` is `.izzy-ds/home/tokens` and `registryRoot` is `.izzy-ds/home` in a consumer), and Plan 1 never hard-codes them:
  - Every Plan 1 call to `loadTokenSource` passes `homeLayout(config).tokens`. Only home-only callers (Plan 3) rely on its `'tokens'` default.
  - `DESIGN.md` and the sidecar are read and written as `homeLayout(config).design` and `homeLayout(config).sidecar`, never as literals.
  - `ALIASES_PATH`, `EXPECTED_DIR`, `CONTRAST_PATH` and the `tokens-dist/` outputs are read, written and pruned only by the home-role `tokens` generator and by core checks that return `[]` in a consumer, so they keep the home root.
- Generated output is byte-identical across runs and machines:
  - Sort keys and lists by code point, never `localeCompare`, except the fixed schema key orders stated in Tasks 7 and 8.
  - No timestamps.
  - JSON is `JSON.stringify(x, null, 2) + '\n'`.
  - Text files end with `\n`, except where DESIGN.md's preserved prose doesn't.
- Contrast thresholds (WCAG 2.2):

  | Level | body | large-text | ui |
  |---|---|---|---|
  | AA (default, `a11yLevel`) | 4.5 | 3 | 3 |
  | AAA | 7 | 4.5 | 3 |

  Ratios are never rounded before comparing. Messages floor them to two decimals.
- Test token files are test inputs:
  - They live only under `test/fixtures/tokens/`, and each `*.tokens.json` file's root `$description` says so. The kit files (`tests/*.json`, `contrast.json`, `aliases.json`) are strict schemas with no `$description`.
  - Tests never use IZZY brand values; the IZZY example tokens belong to Plan 4.
  - Brand names are `fixture-a` and `fixture-b`, and the prefix is `fx`.
- Plan 1 never imports an adapter module. It reads platform outputs only through Plan 0's `adapters` array, and tests use the test-only output and adapter in `test/fixtures/tokens/fixture-output.ts`.

## Review Focus

1. **A resolver `$ref` that leaves `tokens/`** (`../x.tokens.json`, `/etc/x.tokens.json`, `https://…`, a backslash path, a `#` fragment, or a symlink inside `tokens/` pointing elsewhere in the repo). A person expects a refusal that names the ref and where it appears, and nothing read outside `tokens/`. Tests: Task 1.
2. **The same tokens built twice, or on macOS and on Linux CI.** A person expects byte-identical outputs, so freshness never flaps. A source file with its JSON keys in a different order must produce the same bytes. Tests: Task 9.
3. **A DESIGN.md whose prose has CRLF endings, a UTF-8 BOM, `---` horizontal rules or no trailing newline**, or a frontmatter block that never closes. A person expects the prose kept byte-for-byte, and a refusal that leaves the file untouched for the unterminated case. Tests: Task 8.
4. **A brand that lacks a palette slot an appearance alias needs** (broken in only one permutation), or an alias cycle. A person expects an error naming the token, the alias and the `brand/appearance`, never a silently wrong value. Tests: Task 3.
5. **A contrast pair just under its threshold (4.478:1 for body), or a translucent foreground.** A person expects a fail with no rounding up, and the foreground composited over its background before measuring. Tests: Task 12.

## File Structure

```
src/tokens/
  errors.ts               TokenSourceError, KitFileError
  resolver.ts             izzy-ds profile of the DTCG Resolver: load, validate, $ref containment, permutation inputs
  dtcg.ts                 token-document parsing, name and reserved-key rules, alias syntax, value schemas per type
  resolve.ts              per-permutation merge + alias resolution → TokenSource { set: ResolvedSet, … }; tokenSourceResolver
  check-support.ts        homeCheck: the consumer guard and error mapping shared by the home-only core checks
  color.ts                DTCG colour → sRGB, hex, compositing, WCAG contrast (colorjs.io)
  style-dictionary.ts     the shared Style Dictionary harness (Plans 4–6 call it)
  tool-versions.ts        installed style-dictionary / @google/design.md versus compat.json
  aliases.ts              tokens/aliases.json + tokens-dist/css/aliases.css
  registry-build.ts       Registry construction and rendering
  design-md/projection.ts pure projection: frontmatter object + sidecar extensions
  design-md/files.ts      YAML frontmatter, prose-preserving splice, sidecar JSON
  design-md/check.ts      @google/design.md lint + round trip core check
  expected-output.ts      tokens/tests/*.json + core check
  contrast.ts             tokens/contrast.json + core check
  source-check.ts         token-source validity core check
  generator.ts            the `tokens` Generator (tokensGenerator)
src/build/run-build.ts    generateAll, runBuild, orphan removal
src/build/freshness.ts    freshness core check
src/cli/commands/build.ts `izzy-ds build`
Modify: src/core/token-resolvers.ts, src/build/generators.ts, src/check/core-checks.ts, src/cli/program.ts, package.json
test/fixtures/tokens/basic/             test inputs (Task 1 table)
test/fixtures/tokens/fixture-output.ts  test-only PlatformTokenOutput and adapter
test/helpers/tokens-fixture.ts          copyFixture()
test/tokens/*.test.ts, test/build/*.test.ts
```

## Seams with sibling plans

- **Plans 4–6** (platform outputs):
  - Each implements `PlatformTokenOutput.generate(set, config)` and calls `runStyleDictionary` once per permutation that needs a file (Task 5 Interfaces).
  - `generate` is called only for platforms present in `config.outputs` (Plan 0 config; a home lists its own platforms plus those its consumers need). Returned paths must be under `tokens-dist/`, and must not be `tokens-dist/registry.json` or `tokens-dist/css/aliases.css`.
  - Token-generation options come from `config.outputOptions[p]`, never `platforms.<p>.options`, because a home generates outputs for platforms it doesn't configure itself. The `tokens` generator validates `config.outputOptions[p] ?? {}` with the adapter's `outputOptionsSchema` first and passes the parsed value (defaults applied) in `config.outputOptions[p]`. Invalid input fails the build with a `ConfigError` naming `outputOptions.<p>` (Task 9).
  - Plan 6 imports `FONT_WEIGHT_ALIASES` from `src/tokens/dtcg.ts` (Task 2) and never redefines it.
  - Style Dictionary `actions` never run under the harness. An Asset Catalog therefore ships as format outputs, one `files[]` entry per `Contents.json`.
  - Filter out primitives with `isUiToken`.
- **Plan 2** (specs and `check`):
  - Plan 1 lists these core checks in `coreChecks` (Global Constraints, registries):

    | Name | Stage |
    |---|---|
    | `tokens-source` | `spec` |
    | `freshness` | `freshness` |
    | `tokens-expected-output` | `spec` |
    | `tokens-contrast` | `spec` |
    | `tokens-design-md` | `spec` |

  - When `config.role === 'consumer'`, every one of them returns `[]`, except `freshness`, which then covers only generators whose `roles` include `'consumer'` (Task 10).
  - `loadTokenSource(root, tokensDir?)` (Task 3) is available to anything needing resolved tokens; pass `homeLayout(config).tokens`. The registry is read with Plan 0 `loadRegistry`.
  - `freshness` re-runs every registered generator for the repo's role and compares the files of all of them **except those with `checkedElsewhere: true`** (Plan 0 `Generator`), such as Plan 2's `spec-index`, whose staleness Plan 2's spec stage reports (spec §6.4), and Plan 4's pseudo-locale. Those still run, so their paths are never taken for orphans. A stale file is reported once, and Plan 1 never matches generators by name.
  - Plan 1 lists exactly one resolver in Plan 0's `tokenResolvers`: `src/core/token-resolvers.ts` imports `tokenSourceResolver` from `src/tokens/resolve.ts`, which is `(root, config) => loadTokenSource(root, homeLayout(config).tokens).then((s) => s.set)`, so a consumer resolves `.izzy-ds/home/tokens`. Plan 2's attestations read resolved values through it.
- **Plan 3** (lifecycle):
  - `generateAll` and `runBuild` (Task 9) are two-phase: every generator for the repo's role runs against the current disk, then all files are written. Plan 0 `Generator.roles` defaults to `['home']`; role `both` runs every generator.
  - A generator that needs another generator's output, such as the home artifact's digests, must call that generator in memory, not read its file from disk.
  - `removeFileSafe` comes from Plan 0 Task 5 (`src/core/safe-fs.ts`), which owns and tests it; Plan 1 only calls it.
  - `loadTokenSource(root).files` lists the canonical token inputs for the home artifact.

## Task order

Task 1 → 2 → 3. Task 4 needs only Task 1's `package.json`, so it runs in parallel with Tasks 2–3. Task 5 needs Tasks 1–3 (it imports Task 2's `TOKEN_EXTENSION`, and its tests call Task 3's `loadTokenSource`), so it runs after Task 3, in parallel with Tasks 6, 7, 11 and 12. Tasks 7, 11 and 12 also need Task 4, and Tasks 11 and 12 use Task 3's `homeCheck`. Then Task 8 (needs 7), Task 9 (needs 5, 6 and 8), and Tasks 10 and 13 in parallel (both need 9). Each task's registry test asserts only its own entry, so no test depends on which sibling merged first. A registry edit is one import plus one array-literal entry in `src/check/core-checks.ts` or `src/build/generators.ts`, so expect trivial rebase conflicts.

---

### Task 1: Dependencies, test fixture and the Resolver profile

**Files:**
- Modify: `package.json` (dependencies)
- Create: `src/tokens/errors.ts`, `src/tokens/resolver.ts`
- Create: `test/fixtures/tokens/basic/**` (table below), `test/helpers/tokens-fixture.ts`
- Test: `test/tokens/resolver.test.ts`

**Interfaces:**
- Consumes: Plan 0 `resolveInside`, `readTextSafe`, `Permutation`.
- Produces:

```ts
// errors.ts
export class TokenSourceError extends Error {
  constructor(file: string, reason: string, at?: { path?: string; permutation?: Permutation });
  // message: '<file>: [<path>: ][<brand>/<appearance>: ]<reason>'
  readonly file: string;              // repo-relative POSIX
  readonly path?: string;             // token name or JSON location, e.g. 'modifiers.brand.contexts.fixture-a[0]'
  readonly permutation?: Permutation;
}
export class KitFileError extends Error {   // for tokens/{tests,contrast,aliases}
  constructor(file: string, field: string, reason: string);   // message: '<file>: <field>: <reason>'
  readonly file: string; readonly field: string;
}

// resolver.ts
export const TOKENS_DIR = 'tokens';                               // the home default; consumers pass homeLayout(config).tokens
export const RESOLVER_FILE = 'izzy-ds.resolver.json';             // relative to the tokens dir
export const RESOLVER_PATH = 'tokens/izzy-ds.resolver.json';      // the home path (Plan 3 writes it)
export const APPEARANCES = ['light', 'dark', 'high-contrast', 'dark-high-contrast'] as const;  // spec §5.3; §7.3/§7.4 add dark-high-contrast
export type Appearance = (typeof APPEARANCES)[number];
export type Source =
  | { kind: 'file'; file: string }                          // repo-relative, under the tokens dir, ends '.tokens.json'
  | { kind: 'inline'; tokens: Record<string, unknown>; at: string };  // `at` = JSON location in the resolver
export interface ResolverDoc {
  name: string; description?: string;
  foundation: Source[];
  brands: Record<string, Source[]>; defaultBrand: string;
  appearances: Partial<Record<Appearance, Source[]>>;
  defaultAppearance: Appearance;   // the modifier's default; when absent, 'light' if defined, else the first context in APPEARANCES order
  overrides: Record<string, Source[]>;                       // '<brand>.<appearance>' → sources ('none' excluded)
}
export function loadResolver(root: string, tokensDir?: string): Promise<ResolverDoc>;   // tokensDir default TOKENS_DIR; throws TokenSourceError
export function permutationsOf(doc: ResolverDoc): { input: Permutation; resolverInput: Record<string, string> }[];

// test/helpers/tokens-fixture.ts
export function copyFixture(name: string): Promise<string>;  // copies test/fixtures/tokens/<name> into a fresh os.tmpdir() dir
```

**Fixture `test/fixtures/tokens/basic/`** (all test inputs). Every token file's root has `"$description": "Test input for izzy-ds tests. Not a real brand."`. Tiers go on groups via `$extensions["agency.izzy.ds"].tier`. Colours are `srgb`, given here as components and the hex they produce.

| File | Token | Tier | Type | Value |
|---|---|---|---|---|
| `tokens/foundation/scale.tokens.json` | `space.2`, `space.3` | primitive | dimension | 8px, 12px |
| | `space.inline.md` | semantic | dimension | `{space.3}` |
| | `radius.1` | primitive | dimension | 4px |
| | `radius.control` | semantic | dimension | `{radius.1}` |
| | `font.size.3` · `font.weight.regular` · `font.line-height.body` | primitive | dimension · fontWeight · number | 16px · 400 · 1.5 |
| | `motion.duration.fast` | semantic | duration | 150ms |
| | `breakpoint.md` | semantic | dimension | 768px |
| | `shadow.raised` | semantic | shadow | color `{palette.neutral.950}`, offsetX 0px, offsetY 2px, blur 4px, spread 0px |
| `tokens/foundation/components.tokens.json` | `typography.body` | semantic | typography | fontFamily `{font.family.body}`, fontSize `{font.size.3}`, fontWeight `{font.weight.regular}`, letterSpacing 0px, lineHeight `{font.line-height.body}` |
| | `button.primary.background`, `button.primary.focus-ring` | component | color | `{color.action.primary}` |
| | `button.primary.radius` | component | dimension | `{radius.control}` |
| `tokens/brands/fixture-a.tokens.json` | `palette.neutral.50` / `.950` / `palette.accent.500` | primitive | color | [1,1,1] #ffffff / [0.2,0.2,0.2] #333333 / [0,0.4,0.8] #0066cc |
| | `font.family.body` | primitive | fontFamily | `["system-ui", "sans-serif"]` |
| `tokens/brands/fixture-b.tokens.json` | same three palette slots | primitive | color | [1,1,0.8] #ffffcc / [0,0,0.2] #000033 / [0.6,0,0] #990000 |
| | `font.family.body` | primitive | fontFamily | `["serif"]` |
| `tokens/appearance/light.tokens.json` | `color.text.default` · `color.surface.default` · `color.action.primary` · `color.text.on-action` | semantic | color | `{palette.neutral.950}` · `{palette.neutral.50}` · `{palette.accent.500}` · `{palette.neutral.50}` |
| `tokens/appearance/dark.tokens.json` | same four | semantic | color | `{palette.neutral.50}` · `{palette.neutral.950}` · `{palette.accent.500}` · `{palette.neutral.50}` |
| `tokens/overrides/fixture-b.dark.tokens.json` | `color.action.primary` | semantic | color | [0.4,0,0] #660000 |

Other fixture files:
- `tokens/izzy-ds.resolver.json`:
  - `version` `"2025.10"`, `name` `"Fixture System"`, and the same `description` label.
  - Set `foundation` with sources `foundation/scale.tokens.json` and `foundation/components.tokens.json`.
  - Modifier `brand` with contexts `fixture-a` and `fixture-b`, default `fixture-a`.
  - Modifier `appearance` with contexts `light` and `dark`, default `light`.
  - Modifier `brand-appearance` with contexts `none: []` and `fixture-b.dark`, default `none`.
  - `resolutionOrder` is `$ref`s to `#/sets/foundation`, `#/modifiers/brand`, `#/modifiers/appearance`, `#/modifiers/brand-appearance`.
- `tokens/tests/core.json`: four cases, one per permutation, pinning `color.text.default`, `color.surface.default`, `color.action.primary` and `color.text.on-action` as hex strings. Resolved values:

  | Permutation | text.default | surface.default | action.primary | on-action |
  |---|---|---|---|---|
  | fixture-a/light | #333333 | #ffffff | #0066cc | #ffffff |
  | fixture-a/dark | #ffffff | #333333 | #0066cc | #ffffff |
  | fixture-b/light | #000033 | #ffffcc | #990000 | #ffffcc |
  | fixture-b/dark | #ffffcc | #000033 | #660000 | #ffffcc |

- `tokens/contrast.json`: `color.text.default` on `color.surface.default`, and `color.text.on-action` on `color.action.primary`, both `use: "body"`. All eight pass.
- `tokens/aliases.json`: `{ "version": 1, "web": { "--legacy-gap": "space.inline.md" } }`.
- `.izzy-ds/config.json`:
  - A valid Plan 0 config: `"version": 1`, role `both`, prefix `fx`, sourceLocale `en`, locales `["en"]`, a11yLevel `AA`, `"core": { "level": "strict", "gaps": [] }`.
  - `platforms.web`: `{ level: strict, gaps: [], source: [], generated: ["tokens-dist/**"], options: {} }`.
  - `outputs: ["web"]` and `outputOptions: {}`.
  - Empty `globalStyles` and `levelChanges`.

- [ ] **Step 1: Write the failing tests** (`test/tokens/resolver.test.ts`, each on a `copyFixture('basic')` copy, removed in `afterEach`)

- `loads the fixture`: `name === 'Fixture System'`, `defaultBrand === 'fixture-a'`, brand keys `['fixture-a','fixture-b']`, appearance keys `['light','dark']`, `defaultAppearance === 'light'`, override keys `['fixture-b.dark']`, and foundation is two `file` sources with `file === 'tokens/foundation/scale.tokens.json'` first.
- `computes every permutation and its brand-appearance input`: `permutationsOf(doc).map((p) => p.input)` deep-equals:

```ts
[{ brand: 'fixture-a', appearance: 'light' }, { brand: 'fixture-a', appearance: 'dark' },
 { brand: 'fixture-b', appearance: 'light' }, { brand: 'fixture-b', appearance: 'dark' }]
```

  The `resolverInput` for fixture-a/light is `{ brand: 'fixture-a', appearance: 'light', 'brand-appearance': 'none' }`, and for fixture-b/dark it carries `'brand-appearance': 'fixture-b.dark'`.
- `omits the brand-appearance input when the modifier is absent`, and when it is present with only the `none` context (DTCG lets an input leave out a modifier whose default is fixed).
- `defaults the appearance when the modifier has no default`: with `default` removed, contexts `light` and `dark` give `defaultAppearance === 'light'`, and contexts `dark` and `high-contrast` give `'dark'` (the first in `APPEARANCES` order).
- Rejections. Each throws `TokenSourceError` whose `path` names the offending location:
  - `version '2025.07'`
  - a missing `name`
  - an unknown top-level key `extra`
  - an unknown modifier `density`
  - `resolutionOrder` with appearance before brand
  - an inline item in `resolutionOrder`
  - appearance context `sepia`
  - brand without `default`, or with a `default` that isn't a context
  - brand context `Fixture_A`
  - a modifier with zero contexts
  - a `brand-appearance` default that is missing or isn't `none`, a missing `none` context, or a non-empty `none`
  - `brand-appearance` contexts `fixture-c.dark` and `fixture-a.sepia`
- `accepts a one-context appearance modifier` (e.g. dark-only, `default: 'dark'`): the kit never requires a light appearance (spec §10; native guidance about supporting both is impeccable's audit concern, not a token-structure rule).
- `accepts a dark-high-contrast appearance` (spec §7.3, §7.4): add appearance context `dark-high-contrast` (source `appearance/dark.tokens.json`) and brand-appearance context `fixture-a.dark-high-contrast`. Each brand's permutations are `light`, `dark`, `dark-high-contrast` in that order, and fixture-a/dark-high-contrast's `resolverInput` carries `'brand-appearance': 'fixture-a.dark-high-contrast'`.
- `loads from a consumer's tokens dir`: move the copy's `tokens/` to `.izzy-ds/home/tokens/`. `loadResolver(root, '.izzy-ds/home/tokens')` gives a first foundation source with `file === '.izzy-ds/home/tokens/foundation/scale.tokens.json'`.
- `accepts a one-context brand modifier`. izzy-ds deliberately accepts this (DTCG says tools SHOULD raise it) because single-brand projects are the common case.
- `accepts inline token groups as sources` (`kind: 'inline'`, `at` set).
- Review Focus 1, `refuses refs that leave tokens/`. Each of these refs throws, with the ref string and `path: 'modifiers.brand.contexts.fixture-a[0]'` in the error:
  - `../outside.tokens.json`
  - `/etc/x.tokens.json`
  - `https://example.com/x.tokens.json`
  - `brands\\fixture-a.tokens.json`
  - `brands/../brands/fixture-a.tokens.json`
  - `brands/fixture-a.tokens.json#/palette`
  - `tests/core.json` (not `.tokens.json`)
  - a missing file
  - a `$ref` object with a sibling key
  - a symlink `tokens/link.tokens.json` pointing at `<root>/secret.tokens.json`, in its own `it.skipIf(process.platform === 'win32')` case, as Plan 0's symlink tests do

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/resolver.test.ts`
Expected: FAIL, cannot resolve `src/tokens/resolver.js`.

- [ ] **Step 3: Implement**

- `package.json`: add `style-dictionary` `5.7.1`, `@google/design.md` `0.4.0` and `colorjs.io` `0.7.1` to `dependencies`, exact versions. Then run `npm install`; see Global Constraints for the date. If npm reports no matching version, stop and retry after that time; never pin 5.7.0 instead.
- `loadResolver`:
  - Reads `<tokensDir>/RESOLVER_FILE` with `readTextSafe` and validates the izzy-ds profile with zod `strictObject`s.
  - Resolver Module facts verified at designtokens.org/TR/2025.10/resolver: the root properties are `name`, `version`, `description`, `sets`, `modifiers`, `resolutionOrder` and `$schema`; a modifier has `contexts` and an optional `default` that must be a context key; a set has `sources`.
  - The profile requires exactly the `resolutionOrder` `[#/sets/foundation, #/modifiers/brand, #/modifiers/appearance, (#/modifiers/brand-appearance)]` as `$ref` objects.
  - Appearance contexts must be members of `APPEARANCES`.
  - A file `$ref` resolves relative to the tokens dir. It is refused when it is empty, starts with `/`, contains `\`, `#` or `?`, matches `^[A-Za-z][A-Za-z0-9+.-]*:`, has a `..` segment, or doesn't end in `.tokens.json`.
  - It must then pass `resolveInside(path.join(root, tokensDir), ref)`, so a symlink to anywhere outside the tokens dir fails, and the target must be an existing regular file.
- `permutationsOf`: brands sorted by code point; appearances in `APPEARANCES` order.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/resolver.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/tokens/errors.ts src/tokens/resolver.ts test/fixtures/tokens test/helpers/tokens-fixture.ts test/tokens/resolver.test.ts
git commit -m "feat(tokens): load the resolver under the izzy-ds profile"
```

### Task 2: Token documents and DTCG value rules

**Files:**
- Create: `src/tokens/dtcg.ts`
- Test: `test/tokens/dtcg.test.ts`

**Interfaces:**
- Consumes: Plan 0 `DtcgType`, `isValidTokenName`, `ResolvedToken`; Task 1 `TokenSourceError`.
- Produces:

```ts
export const TOKEN_EXTENSION = 'agency.izzy.ds';
export const RESERVED_SEGMENTS: readonly string[];          // ['constructor', 'prototype']
export type TokenTier = ResolvedToken['tier'];   // not Plan 0's check `Tier`
export interface RawToken {
  name: string; file: string;
  type?: DtcgType;          // own $type
  groupType?: DtcgType;     // nearest ancestor group $type within the same document
  tier?: TokenTier;         // own or nearest ancestor $extensions[TOKEN_EXTENSION].tier within the same document
  value: unknown;           // raw $value, may contain aliases
}
export function parseTokenDocument(json: unknown, file: string): RawToken[];   // throws TokenSourceError
export function parseAlias(s: string): string | null;   // '{a.b}' → 'a.b'; no braces → null; any other brace use → throws a plain Error,
                                                        // which Task 3 wraps in TokenSourceError
export function validateValue(type: DtcgType, value: unknown): string | null;  // fully resolved value; null = valid
export const SUB_TYPES: Partial<Record<DtcgType, Record<string, DtcgType>>>;
export const FONT_WEIGHT_ALIASES: Readonly<Record<string, number>>;  // DTCG Format §8.4 table; stable path src/tokens/dtcg.ts, imported by Task 7 and Plan 6
```

- [ ] **Step 1: Write the failing tests**

`parseTokenDocument`:
- `flattens groups into dotted names`: `{ color: { $type: 'color', $extensions: { 'agency.izzy.ds': { tier: 'semantic' } }, text: { default: { $value: '{palette.neutral.950}' } } } }` deep-equals `[{ name: 'color.text.default', file: 'tokens/x.tokens.json', groupType: 'color', tier: 'semantic', value: '{palette.neutral.950}' }]`.
- `a token's own tier overrides its group's`.
- `accepts root $description and $schema, and token $description, $deprecated, $extensions`.
- `rejects a name outside the grammar, naming file and path` (`Color`, `color.text_default`).
- `rejects the reserved segments constructor and prototype` (test inputs).
- `rejects unknown $-keys`.
- `rejects $extends, $root and $ref objects` with a message containing `not supported by izzy-ds`.
- `rejects a token that also has child keys`.
- `rejects a reference as a whole composite element` (`["{base.shadow}", {…}]`, allowed by Format §9) with `a reference as a whole composite element (a shadow layer or gradient stop) is not supported by izzy-ds`: a reference as a whole composite element (a shadow layer or gradient stop) is refused; primitive items, as in dashArray, may be references (`{ "dashArray": ["{size.dash}", "2px"] }` parses), as may a whole `$value` or a composite property's value. `rejects a reference inside a fontFamily list` (`["{font.brand}", "sans-serif"]`, also inside a typography `fontFamily`) with `a reference inside a fontFamily list is not supported by izzy-ds; reference the whole value`; `"{font.brand}"` as the whole value still parses as an alias, and `validateValue('fontFamily')` rejects a list item of that shape too. `rejects nesting deeper than 64 levels` (`MAX_DEPTH`) with a `TokenSourceError` naming the path, not a stack overflow.
- `rejects a tier outside primitive|semantic|component`, and `a $type outside the 13 DTCG types`.

`parseAlias`:
- `'{a.b}'` → `'a.b'`
- `'plain'` → `null`
- `'a {b}'` throws
- `'{a}{b}'` throws

`validateValue` is table-driven, one `it` per type, with these exact cases:
- **color**:
  - Valid: `{ colorSpace: 'srgb', components: [1, 0, 'none'] }`; `{ colorSpace: 'oklch', components: [0.7, 0.1, 50], alpha: 0.5, hex: '#aabbcc' }`.
  - Invalid: `colorSpace 'cmyk'`; srgb component `1.2`; hsl saturation `101`; `alpha 1.5`; `hex '#fff'`.
  - Source: designtokens.org/TR/2025.10/color. The 14 colour spaces; components in [0, 1] for srgb, srgb-linear, display-p3, a98-rgb, prophoto-rgb, rec2020, xyz-d65 and xyz-d50; hue in [0, 360); hsl and hwb s/l/w/b and lab/lch L in [0, 100]; oklab/oklch L in [0, 1]; `hex` 6-digit only.
- **dimension**: `{ value: -2, unit: 'px' }` valid; `unit 'em'` invalid; missing `unit` invalid.
- **fontWeight**: `1`, `1000` and `'semi-bold'` valid; `0`, `1001` and `'Bold'` invalid. Source: Format §8.4 alias table, `thin`/`hairline` 100 … `extra-black`/`ultra-black` 950.
- **duration**: `ms` and `s` valid; `min` invalid.
- **cubicBezier**: `[0.4, -0.5, 0.2, 1.5]` valid; x value `1.2` invalid.
- **number**: `NaN` invalid.
- **strokeStyle**: `'dashed'` valid; `'wavy'` invalid.
- **typography**: all five properties required, so missing `lineHeight` is invalid.
- **shadow**: a single object and an array are both valid; missing `spread` invalid; `inset` optional.
- **border**, **transition**: each missing one property is invalid.
- **gradient**: `position: 1.5` valid (clamped per spec); `[]` invalid.
- **fontFamily**: `[]` invalid.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/dtcg.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Build every intermediate object with `Object.create(null)`.
- Value schemas are zod 4, one per `DtcgType`.
- `SUB_TYPES` covers these composite properties:
  - typography: `fontFamily`, `fontSize` → dimension, `fontWeight`, `letterSpacing` → dimension, `lineHeight` → number
  - shadow: `color`, `offsetX`/`offsetY`/`blur`/`spread` → dimension
  - border: `color`, `width`, `style` → strokeStyle
  - transition: `duration`, `delay` → duration, `timingFunction` → cubicBezier
  - gradient stop: `color`, `position` → number
  - strokeStyle `dashArray` elements → dimension

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/dtcg.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/dtcg.ts test/tokens/dtcg.test.ts
git commit -m "feat(tokens): parse DTCG token documents and validate values"
```

### Task 3: Composition and alias resolution

**Files:**
- Create: `src/tokens/resolve.ts`, `src/tokens/check-support.ts`
- Modify: `src/core/token-resolvers.ts` (import `tokenSourceResolver` and list it in the array literal)
- Test: `test/tokens/resolve.test.ts`, `test/tokens/check-support.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; Plan 0 `ResolvedSet`, `ResolvedToken`, `Config`, `readTextSafe`, `homeLayout`, `loadConfig`, `CoreCheck`, `CoreCheckContext`, `CheckUnitResult`. Neither file imports `src/core/token-resolvers.ts`.
- Produces:

```ts
// resolve.ts
export interface TokenSource {
  set: ResolvedSet;
  name: string; description?: string;   // from the resolver document
  files: string[];                       // the resolver and every token file read; repo-relative (tokens dir included), sorted
}
export function loadTokenSource(root: string, tokensDir?: string): Promise<TokenSource>;   // tokensDir default TOKENS_DIR; throws TokenSourceError
export const tokenSourceResolver: (root: string, config: Config) => Promise<ResolvedSet>;
  // (root, config) => loadTokenSource(root, homeLayout(config).tokens).then((s) => s.set); structurally Plan 0's TokenResolver

// check-support.ts — used by Tasks 11–13
export const SOURCE_INVALID = 'token source invalid (see core:tokens:source)';
export function homeCheck(
  name: string, stage: 'freshness' | 'spec', unit: string,   // unit: the id of the single unit reported when `run` can't run, e.g. 'core:contrast'
  run: (ctx: CoreCheckContext, source: TokenSource) => Promise<CheckUnitResult[]>,
): CoreCheck;
```

`homeCheck(...).run(ctx)`:
- Returns `[]` when `ctx.config.role === 'consumer'`, without reading anything.
- Otherwise returns `run(ctx, await loadTokenSource(ctx.root, homeLayout(ctx.config).tokens))`.
- A thrown `TokenSourceError` gives one unit `{ unit, scope: 'core', stage, outcome: 'not-run', findings: [], detail: SOURCE_INVALID }`.
- A thrown `KitFileError`, or any other throw, gives one `error` unit `unit` whose `detail` is the error's message.

- [ ] **Step 1: Write the failing tests** (on `copyFixture('basic')`; edits use small helpers that rewrite one fixture file)

- `resolves every permutation`:
  - `brands` deep-equals `['fixture-a','fixture-b']` and `appearances` deep-equals `['light','dark']`.
  - `defaultPermutation` is `{ brand: 'fixture-a', appearance: 'light' }`.
  - Permutation inputs are in the Task 1 order.
- `applies the brand-appearance override only to its permutation`: `color.action.primary` components are `[0.4,0,0]` in fixture-b/dark, `[0.6,0,0]` in fixture-b/light, and `[0,0.4,0.8]` in fixture-a/dark.
- `records aliasOf, type and tier`: `color.text.default` in fixture-a/light has `value` deep-equal to `palette.neutral.950`'s, `aliasOf: 'palette.neutral.950'`, `type: 'color'` and `tier: 'semantic'`.
- `resolves aliases inside composites`:
  - `typography.body` in fixture-b/light deep-equals `{ fontFamily: ['serif'], fontSize: { value: 16, unit: 'px' }, fontWeight: 400, letterSpacing: { value: 0, unit: 'px' }, lineHeight: 1.5 }`.
  - `shadow.raised.color` in fixture-b/dark has components `[0,0,0.2]`.
- `type precedence is own $type, then alias target, then group` (DTCG Format §5): an untyped alias in a group typed `dimension` that targets a color token resolves as `color`.
- Review Focus 4:
  - `a missing palette slot names token, alias and permutation`: remove `palette.accent.500` from fixture-b. The `TokenSourceError` message contains `color.action.primary`, `{palette.accent.500}` and `fixture-b/light`, and not `fixture-b/dark` (that permutation is overridden).
  - `an alias cycle lists the chain`: `a.x → {a.y}`, `a.y → {a.x}` gives a message containing `a.x → a.y → a.x`.
- `a token with its own $type dimension aliasing a colour token fails`.
- `a semantic token missing from some permutations fails` (`color.brand-only` only in fixture-b), naming `fixture-a/light` and `fixture-a/dark`.
- `a tier that differs between permutations fails`.
- `an untiered token fails`.
- `a one-segment semantic token fails`.
- `a value invalid after resolution fails naming the permutation`.
- `a name that is a token in one file and a group in another fails naming both files`.
- `files` deep-equals the resolver path plus the seven token files, sorted.
- `each permutation's Map iterates in code-point name order`.
- `reads a consumer's tokens from the home layout`: move a copy's `tokens/` to `.izzy-ds/home/tokens/`.
  - `loadTokenSource(root, '.izzy-ds/home/tokens')` succeeds, every `files` entry starts with `.izzy-ds/home/tokens/`, and its `set` deep-equals the `set` from an unmoved copy.
  - `tokenSourceResolver(root, { ...config, role: 'consumer' })`, where `config` is `await loadConfig(root)` (the move leaves `.izzy-ds/config.json` in place), deep-equals that same set.
- `is listed in tokenResolvers`: `tokenResolvers`, imported from `src/core/token-resolvers.ts`, contains `tokenSourceResolver`.

`check-support.test.ts`, with a stub `run` (`vi.fn`) and a fixture copy:
- `returns [] in a consumer without reading tokens`: a consumer config on a copy whose `tokens/` was removed gives `[]`, and `run` is never called.
- `passes the loaded source to run`: `run` receives a source whose `set` deep-equals `loadTokenSource(root).set`, and its result is returned unchanged.
- `maps an invalid token source to one not-run unit`: with the resolver's `version` set to `'2025.07'`, `homeCheck('x', 'spec', 'core:x', run)` gives exactly `[{ unit: 'core:x', scope: 'core', stage: 'spec', outcome: 'not-run', findings: [], detail: 'token source invalid (see core:tokens:source)' }]`.
- `maps a kit-file error to one error unit`: `run` throwing `new KitFileError('tokens/contrast.json', 'pairs[0]', 'bad')` gives one `error` unit `core:x` with `detail: 'tokens/contrast.json: pairs[0]: bad'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/resolve.test.ts test/tokens/check-support.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `loadTokenSource`, `tokenSourceResolver` and `homeCheck`**

- `loadResolver(root, tokensDir)`, then read each file source once with `readTextSafe(path.join(root, tokensDir), <Source.file with its leading '<tokensDir>/' stripped>)`.
- An inline source is parsed with `file` set to the resolver's repo-relative path, and a `TokenSourceError` it raises carries that `file` and the source's `at` as `path`.
- `parseAlias` throws a plain `Error`. Wrap it in a `TokenSourceError` with the token's `file` and name.
- Merge per permutation per the Resolver's resolution steps (verified): walk `resolutionOrder`, take only the selected context's sources, the last definition of a name wins whole, and aliases resolve after the merge.
- Resolve whole-value and composite aliases recursively, carrying the visiting chain for cycle messages and checking the target type against the token type or `SUB_TYPES`.
- A reference may be a token's whole `$value`, a composite property's value, or a primitive list item (`dashArray` items, typed `dimension` by `SUB_TYPES.strokeStyle.dashArray`). A reference as a whole composite element (a shadow layer or gradient stop) is refused by `parseTokenDocument` (Task 2), so no shadow or gradient list holds an alias.
- Run `validateValue` on every resolved value.
- `ResolvedSet` ordering follows Task 1's `permutationsOf`.
- In `src/core/token-resolvers.ts`, import `tokenSourceResolver` and make it the array literal's one entry.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/resolve.test.ts test/tokens/check-support.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/resolve.ts src/tokens/check-support.ts src/core/token-resolvers.ts test/tokens/resolve.test.ts test/tokens/check-support.test.ts
git commit -m "feat(tokens): resolve every brand x appearance permutation"
```

### Task 4: Colour conversion and WCAG contrast

**Files:**
- Create: `src/tokens/color.ts`
- Test: `test/tokens/color.test.ts`

**Interfaces:**
- Produces:

```ts
export interface DtcgColor { colorSpace: string; components: (number | 'none')[]; alpha?: number; hex?: string }
export interface Srgb { r: number; g: number; b: number; alpha: number }   // 0–1, gamut-mapped to sRGB; from toSrgb every channel and alpha is on the 8-bit grid (k/255), the value that ships
export function toSrgb(c: DtcgColor): Srgb;
export function toHex(c: DtcgColor | Srgb): string;      // '#rrggbb', or '#rrggbbaa' when alpha < 1; lowercase
export function cssColor(c: DtcgColor): string;          // CSS string in the original space, for sidecar `canonical`
export function composite(fg: Srgb, bg: Srgb): Srgb;     // source-over: c = fg·a + bg·(1 − a)
export function contrastRatio(fg: Srgb, bg: Srgb): number;  // WCAG 2.x, fg composited over an opaque bg, unrounded; a translucent fg is measured at the worst 8-bit rounding of its blend
```

- [ ] **Step 1: Write the failing tests** (expected numbers measured with colorjs.io 0.7.1 on 2026-10-26)

```ts
const hex = (h: string) => toSrgb({ colorSpace: 'srgb', components: [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) });
expect(contrastRatio(hex('#767676'), hex('#ffffff'))).toBeCloseTo(4.542224959605253, 10);
expect(contrastRatio(hex('#777777'), hex('#ffffff'))).toBeCloseTo(4.478089453577214, 10);
expect(contrastRatio({ r: 0, g: 0, b: 0, alpha: 0.5 }, hex('#ffffff'))).toBeCloseTo(3.976653024912438, 10);
expect(toHex({ colorSpace: 'hsl', components: [0, 100, 50] })).toBe('#ff0000');
expect(toHex({ colorSpace: 'display-p3', components: [0, 1, 0] })).toBe('#00fb29');   // gamut-mapped
expect(toHex({ colorSpace: 'srgb', components: [0.2, 0.333, 0.667], alpha: 0.5 })).toBe('#3355aa80');
expect(toHex({ colorSpace: 'srgb', components: [0, 0.4, 0.8] })).toBe('#0066cc');
expect(cssColor({ colorSpace: 'oklch', components: [0.7, 0.1, 50] })).toBe('oklch(70% 0.1 50)');
```

- `'none' components convert as 0` (srgb `[1, 'none', 0]` gives `#ff0000`).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/color.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement with colorjs.io 0.7.1**

Facts verified with Context7 (`/color-js/color.js`) and a local probe:
- Use `new Color(space, coords, alpha)`, then `.to('srgb')`, then `.toGamut({ space: 'srgb' })`.
- Map DTCG space names to colorjs ids with the same table Style Dictionary 5.7 uses: `display-p3` → `p3`, `a98-rgb` → `a98rgb`, `prophoto-rgb` → `prophoto`; all other ids are identical.
- Ratios come from `.contrast(other, 'WCAG21')`. That call ignores alpha, so composite first.
- Don't use `toString({ format: 'hex' })` for `toHex`: it shortens to `#f00`. Build the hex from `Math.round(c * 255)`, with NaN treated as 0.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/color.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/color.ts test/tokens/color.test.ts
git commit -m "feat(tokens): add sRGB conversion and WCAG contrast"
```

### Task 5: The shared Style Dictionary harness and tool versions

**Files:**
- Create: `src/tokens/style-dictionary.ts`, `src/tokens/tool-versions.ts`, `test/fixtures/tokens/fixture-output.ts`
- Test: `test/tokens/style-dictionary.test.ts`, `test/tokens/tool-versions.test.ts`

**Interfaces:**
- Consumes: Plan 0 `ResolvedToken`, `GeneratedFile`, `PlatformTokenOutput`, `Adapter`, `loadCompat`, `compareTools`, `CompatIssue`; Task 2 `TOKEN_EXTENSION`; in tests only, Task 1 `copyFixture` and Task 3 `loadTokenSource`.
- Produces (Plans 4–6 rely on these exactly):

```ts
// style-dictionary.ts
import type { PlatformConfig as SdPlatformConfig, Hooks, TransformedToken } from 'style-dictionary/types';   // not Plan 0's PlatformConfig
export class HarnessError extends Error {}
export function runStyleDictionary(
  tokens: ReadonlyMap<string, ResolvedToken>,   // one permutation's tokens, primitives included
  platform: SdPlatformConfig,                   // Style Dictionary's PlatformConfig: transformGroup/transforms, prefix, buildPath, files[]
  hooks?: Hooks,                                // formats/transforms/filters for this call only
): Promise<GeneratedFile[]>;                   // never touches disk
export function isUiToken(token: TransformedToken): boolean;   // tier !== 'primitive'

// tool-versions.ts
export function tokenToolVersions(): Promise<Record<'style-dictionary' | '@google/design.md', string>>;
export function tokenToolIssues(): Promise<CompatIssue[]>;     // compareTools against compat.json for both

// test/fixtures/tokens/fixture-output.ts (test only)
export const fixtureOutput: PlatformTokenOutput;   // platform 'web'; one CSS file per permutation
export const fixtureAdapter: Pick<Adapter, 'platform' | 'outputOptionsSchema' | 'tokenOutput'>;
  // { platform: 'web', outputOptionsSchema: z.strictObject({}), tokenOutput: fixtureOutput }
```

`fixtureOutput.generate(set, config)` calls `runStyleDictionary(perm.tokens, { transformGroup: 'css', prefix: config.prefix, buildPath: 'tokens-dist/fixture/', files: [{ destination: '<brand>-<appearance>.css', format: 'css/variables', filter: isUiToken }] })` once per permutation.

- [ ] **Step 1: Write the failing tests** (permutation tokens from `loadTokenSource` on a fixture copy; `process.chdir` into an empty temp dir around each call)

- `formats in memory`: call it for fixture-a/light with `{ transformGroup: 'css', prefix: 'fx', buildPath: 'tokens-dist/fixture/', files: [{ destination: 'a.css', format: 'css/variables' }] }`. The result is exactly one file with `path === 'tokens-dist/fixture/a.css'`. Its contents contain `--fx-color-text-default: #333333;` and `--fx-space-inline-md: 12px;`, and the temp cwd is still empty afterwards. The cases below vary this config.
- `keeps aliases as references`: with `options.outputReferences: true` and no filter, the output contains `--fx-color-text-default: var(--fx-palette-neutral-950);`.
- `isUiToken drops primitives`: the filtered output has no `--fx-palette-`.
- `turns Style Dictionary warnings into errors`: `outputReferences: true` plus `filter: isUiToken` rejects with a message containing `filtered out token references`.
- `hooks are per call`: a format registered through `hooks` in one call is unknown in the next call without `hooks`, so it rejects.
- `refuses a destination that isn't relative POSIX`: `buildPath: '../'`, `destination: '/abs.css'` or `destination: 'a\\b.css'` rejects with `HarnessError` before any output is returned. The `tokens-dist/` rule is the generator's (Task 9).
- `refuses non-text output`: a hook format returning `{}` rejects with `HarnessError`.
- `does not mutate the input map`: after a call, the map deep-equals a `structuredClone` of it taken before the call.
- `tool versions`: `tokenToolVersions()` deep-equals `{ 'style-dictionary': '5.7.1', '@google/design.md': '0.4.0' }`, and `tokenToolIssues()` deep-equals `[]`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/style-dictionary.test.ts test/tokens/tool-versions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`runStyleDictionary` builds a DTCG tree from `tokens` with `Object.create(null)` objects. Each token becomes `{ $type, $value: aliasOf ? '{' + aliasOf + '}' : value, $extensions: { [TOKEN_EXTENSION]: { tier } } }`, so aliases resolve back to the same values. It then runs `await new StyleDictionary({ tokens: tree, usesDtcg: true, log: { verbosity: 'silent', warnings: 'error' }, hooks, platforms: { p: platform } }).formatPlatform('p')`. Each `{ output, destination }` is mapped to a `GeneratedFile`: the path must be relative POSIX with no `..` segment, and the output must be a string or `Uint8Array`.

Style Dictionary facts (Context7 `/style-dictionary/style-dictionary`, plus a probe of 5.7.0):
- `formatPlatform(name)` returns `{ output, destination }[]`, where `destination` is `buildPath + destination`.
- It writes no files and runs no platform `actions`.
- It leaves the input tree unmodified.
- `usesDtcg` is auto-detected.
- Config-level `hooks` are per instance.
- The `css` transform group turns DTCG srgb colour objects into `#rrggbb` and dimension objects into `12px`.
- `$extensions` survives onto `TransformedToken`.
- `StyleDictionary.VERSION` is a static string.

`tokenToolVersions`:
- `style-dictionary`: read `StyleDictionary.VERSION`.
- `@google/design.md`: resolve `import.meta.resolve('@google/design.md/linter')`, walk up to the package root and read its `package.json` with `fs.readFile`. Verified: the package's `exports` lists only `.` and `./linter`, so `package.json` can't be imported directly.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/style-dictionary.test.ts test/tokens/tool-versions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/style-dictionary.ts src/tokens/tool-versions.ts test/fixtures/tokens/fixture-output.ts test/tokens/style-dictionary.test.ts test/tokens/tool-versions.test.ts
git commit -m "feat(tokens): add the per-permutation Style Dictionary harness"
```

### Task 6: Registry and project aliases

**Files:**
- Create: `src/tokens/aliases.ts`, `src/tokens/registry-build.ts`
- Test: `test/tokens/registry-build.test.ts`

**Interfaces:**
- Consumes: Task 3 `loadTokenSource`; Plan 0 `Registry`, `RegistryToken`, `platformNames`, `assertNoCollisions`, `NameCollisionError`, `loadRegistry`, `cssIdent`, `Platform`.
- Produces:

```ts
// aliases.ts
export const ALIASES_PATH = 'tokens/aliases.json';
export const ALIASES_CSS_PATH = 'tokens-dist/css/aliases.css';
export interface ProjectAliases { web: Record<string, string> }   // CSS custom property → registry token name
export function loadAliases(root: string): Promise<ProjectAliases>;  // absent → { web: {} }; invalid schema or alias name → KitFileError
export function renderAliasesCss(aliases: ProjectAliases, registry: Registry): string;
// registry-build.ts
export function buildRegistry(set: ResolvedSet, prefix: string, aliases: ProjectAliases,
                              generated: Record<Platform, string[]>): Registry;
  // alias target not a registry token → KitFileError; any collision → NameCollisionError
export function renderRegistry(r: Registry): string;
```

- [ ] **Step 1: Write the failing tests**

- `lists semantic and component tokens only`. Registry token names deep-equal:

```ts
['breakpoint.md', 'button.primary.background', 'button.primary.focus-ring', 'button.primary.radius',
 'color.action.primary', 'color.surface.default', 'color.text.default', 'color.text.on-action',
 'motion.duration.fast', 'radius.control', 'shadow.raised', 'space.inline.md', 'typography.body']
```

- `uses Plan 0 platform names and attaches aliases`:
  - `color.text.default` deep-equals `{ name: 'color.text.default', type: 'color', tier: 'semantic', names: platformNames('color.text.default', 'color', 'fx'), aliases: [] }`.
  - `space.inline.md` has `aliases: ['--legacy-gap']`.
- `round-trips through loadRegistry`: write `renderRegistry(r)` with `writeFileSafe` to `REGISTRY_PATH`. `loadRegistry(root)` then deep-equals `r`, and `generated` keeps all three platform keys.
- `propagates platform collisions`: adding `color.text-default` throws `NameCollisionError`.
- Alias rejections:
  - `buildRegistry` throws `KitFileError` with `file: 'tokens/aliases.json'` and `field: 'web.--legacy-gap'` for an alias to the primitive `space.3` or to an unknown token.
  - `loadAliases` throws `KitFileError` for an alias named `--a b`; names must match `^--[A-Za-z0-9_-]+$`.
  - `buildRegistry` throws `NameCollisionError` with `platform: 'web'` for an alias named `--fx-color-text-default`, with `names` deep-equal to `['--fx-color-text-default', 'color.text.default']`.
- `renderAliasesCss` equals exactly:

```css
/* Generated by izzy-ds from tokens/aliases.json. Do not edit. */
:root {
  --legacy-gap: var(--fx-space-inline-md);
}
```

- `loadAliases on a repo without tokens/aliases.json` deep-equals `{ web: {} }`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/registry-build.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Take tokens from the default permutation. Every permutation has the same non-primitive names, types and tiers (Task 3 guarantees it).
- Sort tokens by name. Sort `aliases` and each `generated` list.
- Call `assertNoCollisions` over the registry tokens, then check each alias name against every web name. A clash throws `new NameCollisionError([<alias>, <token>], 'web')`.
- Write CSS names through `cssIdent`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/registry-build.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/aliases.ts src/tokens/registry-build.ts test/tokens/registry-build.test.ts
git commit -m "feat(tokens): build the closed registry with project aliases"
```

### Task 7: DESIGN.md projection

**Files:**
- Create: `src/tokens/design-md/projection.ts`
- Test: `test/tokens/design-md-projection.test.ts`

**Interfaces:**
- Consumes: Tasks 3–4; Plan 0 `designMdName`, `designMdSection`, `assertNoCollisions`, `NameCollisionError`; Task 2 `FONT_WEIGHT_ALIASES`.
- Produces:

```ts
export interface DesignMdTypography { fontFamily: string; fontSize: string; fontWeight: number; lineHeight: number; letterSpacing: string }
export type ProjectedValue = string | DesignMdTypography;
export interface DesignMdFrontmatter {
  name: string; description?: string;
  colors: Record<string, string>; typography: Record<string, DesignMdTypography>;
  rounded: Record<string, string>; spacing: Record<string, string>;
  components: Record<string, Record<string, string>>;
}
export interface SidecarExtensions {
  colorMeta: Record<string, { canonical: string }>;
  shadows: { name: string; value: string }[];
  motion: { name: string; value: string }[];
  breakpoints: { name: string; value: string }[];
  nameMap: Record<string, string>;      // token → 'colors.text-default' | 'components.button-primary.backgroundColor' | 'extensions.shadows.raised' …
  notProjected: { name: string; reason: 'type-not-projected' | 'component-property-not-projected' }[];
  permutations: { brand: string; appearance: string; values: Record<string, ProjectedValue> }[];
}
export interface Projection { frontmatter: DesignMdFrontmatter; extensions: SidecarExtensions }
export function projectDesignMd(set: ResolvedSet, meta: { name: string; description?: string }): Projection;
```

**Mapping** (spec §5.5; primitives are out of scope by §5.2 and aren't listed). The source is the registry tokens of the **projected permutation**: brand `set.defaultPermutation.brand`, appearance `light` when `set.appearances` includes `light`, otherwise `set.defaultPermutation.appearance`, so a dark-only project projects dark. A token's frontmatter section is Plan 0 `designMdSection(name, type, tier)`; the table restates it and routes the tokens it maps to `null`:

| Token | Destination | Key | Value |
|---|---|---|---|
| semantic `color` | `colors` | `designMdName(name)` | `toHex` |
| semantic `typography` | `typography` | `designMdName` | fontFamily array joined `', '`; dimensions as `'16px'`; fontWeight a number (`FONT_WEIGHT_ALIASES` for strings); lineHeight a number |
| semantic `dimension`, first segment `radius` / `space` | `rounded` / `spacing` | `designMdName` | `'4px'`, `'1rem'` |
| `component` tier | `components[<all segments but last, joined '-'>][prop]` | last segment: `background`/`background-color` → backgroundColor; `text`/`text-color`/`foreground` → textColor (both `color`); `typography` (typography); `radius`/`rounded` → rounded; `padding`, `size`, `height`, `width` (`dimension`). Any other last segment, or a type mismatch, is `component-property-not-projected` | `{<section>.<key>}` when `aliasOf` is projected in the matching section (`colors` for the two colour props; `typography`; `rounded`; `spacing` for padding/size/height/width), else the literal. A typography prop without such a reference is `component-property-not-projected` |
| semantic `shadow` | `extensions.shadows` | `designMdName` | `[inset ]<offsetX> <offsetY> <blur> <spread> <hex>`, joined `', '` |
| semantic `duration` / `cubicBezier` / `transition` | `extensions.motion` | `designMdName` | `150ms` / `cubic-bezier(a, b, c, d)` / `<duration> <timing> <delay>` |
| semantic `dimension`, first segment `breakpoint` | `extensions.breakpoints` | `designMdName` | `'768px'` |
| anything else | `extensions.notProjected` | token name | reason |

`colorMeta[key].canonical = cssColor(value)` only for colours whose `colorSpace` isn't `srgb`. `permutations` covers every other permutation, listing only tokens in `nameMap` whose projected value differs from the projected permutation's; permutations with no differences are omitted. Every map is sorted by key, and every array by `name`, then brand and appearance.

- [ ] **Step 1: Write the failing tests**

- `projects the fixture's default brand in light`. `frontmatter` deep-equals:

```ts
{ name: 'Fixture System', description: 'Test input for izzy-ds tests. Not a real brand.',
  colors: { 'action-primary': '#0066cc', 'surface-default': '#ffffff', 'text-default': '#333333', 'text-on-action': '#ffffff' },
  typography: { body: { fontFamily: 'system-ui, sans-serif', fontSize: '16px', fontWeight: 400, lineHeight: 1.5, letterSpacing: '0px' } },
  rounded: { control: '4px' }, spacing: { 'inline-md': '12px' },
  components: { 'button-primary': { backgroundColor: '{colors.action-primary}', rounded: '{rounded.control}' } } }
```

- `fills the sidecar extensions`:
  - `shadows` deep-equals `[{ name: 'raised', value: '0px 2px 4px 0px #333333' }]`.
  - `motion` deep-equals `[{ name: 'duration-fast', value: '150ms' }]`.
  - `breakpoints` deep-equals `[{ name: 'md', value: '768px' }]`.
  - `notProjected` deep-equals `[{ name: 'button.primary.focus-ring', reason: 'component-property-not-projected' }]`.
  - `nameMap['color.text.default'] === 'colors.text-default'`, and `nameMap` has 12 entries.
- `lists only differing values per permutation`: the fixture-a/dark entry's `values` deep-equals `{ 'color.surface.default': '#333333', 'color.text.default': '#ffffff' }`.
- `projects light even when the default appearance is dark`: the fixture set with `defaultPermutation.appearance` set to `'dark'` gives the same `frontmatter` as above, and `permutations` still has a fixture-a/dark entry.
- `projects the default appearance when there is no light`: a dark-only literal set (`appearances: ['dark']`, default fixture-a/dark, `color.text.default` `#ffffff`) gives `colors['text-default'] === '#ffffff'`.
- Edge cases, each on a one-permutation literal `ResolvedSet` built by a test helper:
  - An `oklch` colour gets `colorMeta.canonical`.
  - A semantic `fontWeight` token is `type-not-projected`.
  - A component `padding` aliasing a primitive projects as the literal `'8px'`.
  - A component `typography` aliasing `typography.body` projects as `'{typography.body}'`.
  - Typography `fontWeight: 'bold'` projects as `700`.
- `collisions count only within one DESIGN.md section`, each before anything is returned:
  - `color.text.default` + `focus.text.default` (two colours, both `colors.text-default`) throws `NameCollisionError` with `platform: 'design-md'` and both names.
  - `typography.label` (typography) + `letter-spacing.label` (semantic dimension) doesn't throw; `letter-spacing.label` is `type-not-projected`.
  - `button.primary.background` + `button.primary.background-color` (both `components.button-primary.backgroundColor`) throws `NameCollisionError` with `platform: 'design-md'` and both names.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/design-md-projection.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `projectDesignMd`**

`description` comes from `meta.description`. The fixture copies its `$description` label into the resolver `description`.

Collisions: first call Plan 0 `assertNoCollisions` over the projected permutation's non-primitive tokens. Its design-md rule compares names only within one `designMdSection`, so Plan 1 adds no per-name rule of its own. The one projection-specific guard: two component tokens landing on the same `components.<component>.<prop>`, which Plan 0's per-name rule can't see, throw `new NameCollisionError([<first>, <second>], 'design-md')`, names in code-point order.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/design-md-projection.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/design-md/projection.ts test/tokens/design-md-projection.test.ts
git commit -m "feat(tokens): project tokens onto the DESIGN.md schema"
```

### Task 8: DESIGN.md frontmatter and the impeccable sidecar

**Files:**
- Create: `src/tokens/design-md/files.ts`
- Test: `test/tokens/design-md-files.test.ts`

**Interfaces:**
- Consumes: Task 7; Plan 0 `yamlScalar`.
- Produces:

```ts
// No path constants: Task 9 reads and writes these files at homeLayout(config).design and homeLayout(config).sidecar.
export class DesignMdError extends Error {}
export function renderFrontmatter(fm: DesignMdFrontmatter): string;            // '---\n' … '---\n'
export function spliceFrontmatter(existing: string | null, frontmatter: string): string;  // throws DesignMdError
export function renderSidecar(p: Projection, title: string, existing: string | null): string;
export function sidecarGeneratedPart(json: string): { schemaVersion: unknown; title: unknown; extensions: unknown } | null;
  // the generated part of a sidecar (spec §9.3: header + extensions); null when `json` isn't a JSON object. Task 10 compares it.
```

- [ ] **Step 1: Write the failing tests**

`renderFrontmatter`:
- `renders the fixture projection`: `yaml.parse` of the text between the delimiters deep-equals:

```ts
{ version: 'alpha', name: 'Fixture System', description: 'Test input for izzy-ds tests. Not a real brand.',
  colors: { 'action-primary': '#0066cc', 'surface-default': '#ffffff', 'text-default': '#333333', 'text-on-action': '#ffffff' },
  typography: { body: { fontFamily: 'system-ui, sans-serif', fontSize: '16px', fontWeight: '400', lineHeight: '1.5', letterSpacing: '0px' } },
  rounded: { control: '4px' }, spacing: { 'inline-md': '12px' },
  components: { 'button-primary': { backgroundColor: '{colors.action-primary}', rounded: '{rounded.control}' } } }
```

- `omits empty sections`.
- `passes @google/design.md lint`: with `const report = lint(rendered)`, `report.summary.errors === 0`, and `new DtcgEmitterHandler().execute(report.designSystem)` has `data.typography.body.$value.lineHeight === 1.5`. Verified on 0.4.0: `lineHeight` is read only when it's a YAML string, so it must be quoted.

`spliceFrontmatter`:
- `null` → the frontmatter alone.
- `'## Overview\n\nProse.\n'`, which has no frontmatter, gives the frontmatter followed by those exact bytes.
- Review Focus 3, `keeps the prose byte-for-byte`. For an existing file of the form `'﻿---\r\nname: x\r\n---\r\n## Overview\r\n\r\n---\r\n\r\nNo trailing newline'`, the result:
  - starts with `'﻿---\n'`;
  - ends with exactly the body after the closing `---\r\n`, checked with `Buffer.compare(...) === 0`.
- `refuses an unterminated frontmatter`: `'---\nname: x\n## Overview\n'` throws `DesignMdError`.
- `is idempotent`: `splice(splice(x, fm), fm) === splice(x, fm)`.

`renderSidecar`:
- `writes impeccable's schemaVersion 2 shape`. Its JSON has:
  - `schemaVersion === 2` and `title === 'Design System: Fixture System'`;
  - `extensions` keys `['colorMeta','shadows','motion','breakpoints','nameMap','notProjected','permutations']`;
  - `components` deep-equal to `[]`;
  - no `generatedAt`;
  - a final `'\n'`.
- `preserves impeccable-authored components and narrative`: given an existing sidecar with `components: [{ name: 'X', kind: 'button', refersTo: 'button-primary', description: 'd', html: '<button></button>', css: '' }]` and a `narrative`, both survive verbatim.
- `preserves unknown top-level keys`: an existing sidecar with `generatedAt: '2026-10-01T00:00:00Z'` and `zz: 1` keeps both verbatim, and the output's top-level keys are `['schemaVersion','title','extensions','components','narrative','generatedAt','zz']` when it also has a `narrative`.
- `treats unparseable existing JSON as absent`.

`sidecarGeneratedPart`:
- On a rendered fixture sidecar it deep-equals `{ schemaVersion: 2, title: 'Design System: Fixture System', extensions: <the projection's extensions> }`.
- It is unchanged by re-serialising the file without indentation, by different `components` or `narrative`, and by an added `generatedAt`.
- It returns `null` for `'not json'` and for `'[]'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/design-md-files.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `renderFrontmatter` writes lines by hand, with two-space indentation:
  - Key order: `version` (`"alpha"`), `name`, `description` (only when set), `colors`, `typography`, `rounded`, `spacing`, `components`.
  - Typography property order: `fontFamily`, `fontSize`, `fontWeight`, `lineHeight`, `letterSpacing`.
  - Every key and scalar goes through `yamlScalar`. Numbers are written as strings.
- `spliceFrontmatter`:
  - Keep an optional leading BOM.
  - A frontmatter block opens only with a first line of exactly `---` (LF or CRLF) and closes at the next line of exactly `---`.
  - The body is every byte after the closing line's terminator.
- `renderSidecar`:
  - The generated part, which is the header and `extensions` (spec §9.3), comes first: `schemaVersion: 2`, `title`, `extensions`. It never writes a `generatedAt` of its own (Global Constraints: no timestamps).
  - The project-owned part follows, copied verbatim from the existing sidecar: `components` (else `[]`), `narrative` (only when present), then every other top-level key in code-point order.
  - Sidecar facts verified in impeccable `skill-v4.7.0`:
    - `skill/reference/document.md` Step 4b gives the schema: top-level `schemaVersion`, `generatedAt`, `title`, `extensions`, `components`, `narrative`.
    - `crates/context/src/staleness.rs` decides staleness from file mtimes (`DESIGN.md` newer than the sidecar means stale) and never reads `generatedAt`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/design-md-files.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/design-md/files.ts test/tokens/design-md-files.test.ts
git commit -m "feat(tokens): write DESIGN.md frontmatter and the impeccable sidecar"
```

### Task 9: The tokens generator and `izzy-ds build`

**Files:**
- Create: `src/tokens/generator.ts`, `src/build/run-build.ts`, `src/cli/commands/build.ts`
- Modify: `src/build/generators.ts`, `src/cli/program.ts`
- Test: `test/build/run-build.test.ts`, `test/cli/build.test.ts`

**Interfaces:**
- Consumes: Tasks 3 and 5–8; Plan 0 `Generator`, `generators`, `adapters`, `Adapter`, `homeLayout`, `HomeLayout`, `loadConfig`, `ConfigError`, `writeFileSafe`, `removeFileSafe` (Plan 0 Task 5 owns and tests it), `resolveInside`, `loadRegistry`, `UnsafePathError`. `generator.ts` imports the `adapters` registry but never `src/build/generators.ts`.
- Produces:

```ts
// generator.ts
export type TokenOutputAdapter = Pick<Adapter, 'platform' | 'outputOptionsSchema' | 'tokenOutput'>;
export function createTokensGenerator(adapters: () => readonly TokenOutputAdapter[]): Generator;   // name 'tokens'; no `roles`, so home only
export const tokensGenerator: Generator;   // createTokensGenerator(() => adapters); src/build/generators.ts imports and lists it
export function designMdOutputs(root: string, source: TokenSource, layout: HomeLayout): Promise<{ projection: Projection; designMd: string; sidecar: string }>;
  // reads the current layout.design and layout.sidecar (absent → null), then projectDesignMd(source.set, source)
  // + spliceFrontmatter(existing, renderFrontmatter(…)) + renderSidecar(projection, `Design System: ${source.name}`, existing)
// run-build.ts
export class BuildError extends Error { readonly generator?: string; readonly path?: string }
export function generateAll(root: string, config: Config, gens?: readonly Generator[]): Promise<GeneratedFile[]>;
export function findOrphans(root: string, produced: readonly GeneratedFile[]): Promise<string[]>;
export function runBuild(root: string, config: Config, gens?: readonly Generator[]): Promise<{ written: string[]; removed: string[] }>;
// cli/commands/build.ts
export function buildCommand(o: { root: string; out: (s: string) => void; err: (s: string) => void; generators?: readonly Generator[] }): Promise<0 | 2>;
export function register(program: Command): void;   // `izzy-ds [--root <dir>] build`: the root is Plan 2's projectRoot (src/cli/project-root.ts), found from the current folder unless the global --root names it
```

`createTokensGenerator(...).generate(root, config)` steps, in order:
1. If `tokenToolIssues()` is non-empty, throw `BuildError`.
2. `loadTokenSource(root, homeLayout(config).tokens)`.
3. For each platform `p` in `config.outputs`, in order `web`, `ios`, `android`:
   - Find the adapter whose `platform` is `p`. None throws `BuildError('no token output registered for platform <p>')`.
   - `safeParse` `config.outputOptions[p] ?? {}` with its `outputOptionsSchema`. On failure, throw `new ConfigError(field, message)`, where `field` is `outputOptions.<p>`, extended by the first zod issue's path when it has one (e.g. `outputOptions.ios.systemFontRoles`), and `message` starts with that field.
   - Call `tokenOutput.generate(set, { ...config, outputOptions: { ...config.outputOptions, [p]: parsed } })`.
   - Any returned path not under `tokens-dist/` throws `BuildError`.
4. `loadAliases`. Add `tokens-dist/css/aliases.css` only when `config.outputs` includes `web` and the aliases' `web` map is non-empty. It is keyed on `outputs`, not `platforms.web`, so a home that doesn't build web itself still ships it to web consumers.
5. `buildRegistry(set, config.prefix, aliases, generated)`, where `generated[p]` is the paths returned by platform `p`'s `tokenOutput.generate`, plus `tokens-dist/css/aliases.css` under `web` when step 4 produced it, sorted. A platform not in `config.outputs` gets `[]`. `tokens-dist/registry.json`, DESIGN.md and the sidecar are never listed.
6. `designMdOutputs(root, source, homeLayout(config))`.
7. Return the platform files (sorted), the aliases CSS, `tokens-dist/registry.json`, then `homeLayout(config).design`, its mirror when there is one, `homeLayout(config).sidecar`, and the sidecar's mirror. Each DESIGN.md stays ahead of its sidecar so a sidecar is never older than its DESIGN.md.
   - **The DESIGN.md mirror** (Plan 4 W1 Next.js run, M3; `src/tokens/design-md/mirror.ts` `designMdMirror(config)`): in a home (role `home` or `both`) with `platforms.web` and a `packageDir` other than `.`, the same bytes as DESIGN.md also go to `<packageDir>/DESIGN.md`, and the sidecar's to `<packageDir>/.impeccable/design.json`: impeccable reads the sidecar beside the DESIGN.md it finds (`impeccable detect --help`: `--no-design-system` "Do not load local DESIGN.md / .impeccable/design.json context"; `impeccable-design.ts` reads `<dir>/.impeccable/design.json`). impeccable looks for a file's DESIGN.md from its folder up to the nearest `package.json`, so from a web app below the root it never reaches the root DESIGN.md, and a hand copy there went stale silently. Both are generated files like the others: freshness reports them stale (`core/stale-output`) after a token change without a rebuild, or after a hand edit (in its own words, below). `packageDir` `.`, no `platforms.web`, or a consumer: no mirror (a consumer's is Plan 3's consumer-init task).
     - **Ownership** (PR #14 Codex, P1, the build replaced a team's existing `app/DESIGN.md` without a check; and its re-review, P1: a committed record of what the build wrote, `.izzy-ds/mirrors.json`, is a pull request's to edit, so a forged entry made the build delete an unrelated `docs/team/DESIGN.md` as an orphan or authorised overwriting a team file. Ruling: no record; ownership only from facts a pull request can't forge). `assertMirrorsWritable`, run by `runBuild` before the first write: a mirror is written only at a destination the current config generates (`mirrorHomes(config)`: `<packageDir>/DESIGN.md` and `<packageDir>/.impeccable/design.json`, each with the home file it mirrors), and only when `mirrorWritable` holds: the destination is absent, already holds exactly the bytes about to be written (nothing changes, and an interrupted build can finish), holds the home's file as it is on disk before this build writes it (read first, then written: two builds in a row work without a commit between them; the same trust as `HEAD`'s, since a destination that differs from the home is still never overwritten), or holds the home's file as committed at `HEAD`, for a home edited by hand but not yet rebuilt (Plan 2's `committedBytes`, `git show HEAD:./<home>`, read-only; outside git, before the first commit, or when git can't say, that condition doesn't apply). First, whatever equality holds (PR #14 Codex round 3, P1: a pull request copied a team's `app/DESIGN.md`, frontmatter metadata of its own included, into the root DESIGN.md, and home equality then allowed overwriting the team file), a destination whose frontmatter holds any key `renderFrontmatter` doesn't write (`FRONTMATTER_KEYS`; `frontmatterKeys` reads the block as `spliceFrontmatter` finds it, and one it can't read counts as holding others), or a sidecar destination with a top-level key the home's sidecar, as the build writes it, doesn't have, is never overwritten. The build trusts the reviewed home and config (design §7): a pull request that rewrites the root DESIGN.md or the config changes what the build produces, visibly in review. Anything else, a team file or a hand-edited mirror, sidecar included, is `BuildError('<path> exists and isn't izzy-ds's mirror; move what you need into <home counterpart>, delete <path>, then run izzy-ds build')` (`DESIGN.md` or `.impeccable/design.json`), and nothing is written.
     - **Never deleted:** the build never removes a mirror. One no longer generated (after `packageDir` moves) stays, and Plan 4's `web/design-md-copy` reports it, even when it is identical to the home's: `<path> isn't generated by izzy-ds any more (or never was); delete it`.
     - **Hand-edited mirrors:** freshness's stale-output finding for a mirror whose bytes are neither the home's (on disk or as committed at `HEAD`) nor the current output (`mirrorWritable` false) says `<path> was edited by hand, so izzy-ds build won't overwrite it: move your changes into <home counterpart>, delete <path>, then run izzy-ds build`; the sidecar the same. A stale mirror that still holds the committed home says `<path> is out of date; run izzy-ds build`, as any output.
     - Tests (`run-build.test.ts`): a first mirror is written and no record; a pre-existing team `app/DESIGN.md` or `app/.impeccable/design.json` is refused and every file stays byte-identical; outside git an existing mirror is rewritten only when it already holds the bytes (a token change then refuses); in a git work tree a rebuild after a home change overwrites the mirror that equalled `HEAD`'s home, a hand-edited one is refused, Codex's forged record (`docs/team/DESIGN.md` and `app/DESIGN.md` named with their hashes) deletes nothing and authorises no overwrite, `packageDir` app → web removes nothing (an identical old mirror stays), and a fresh `git clone` rebuilds cleanly. `test/cli/build.test.ts`: a `packageDir` move prints only the written count.

`generateAll`:
- Runs only the generators for `config.role`, in array order, against the current disk. Role `both` runs every generator; `home` and `consumer` run those whose `roles ?? ['home']` includes the role. So Plan 1's `tokens` generator never runs in a consumer.
- Throws `BuildError` when a path fails `resolveInside` or isn't POSIX-relative, or when two generators return the same path; the error names both generators.
- Writes nothing.

`runBuild`:
- Calls `generateAll`, then writes every file in order with `writeFileSafe`.
- Removes `findOrphans`'s `deletable` orphans with `removeFileSafe`. Orphans are paths in the on-disk registry's `generated` lists that exist on disk and weren't produced this time; when the on-disk registry is unreadable there are no orphans. The registry is committed, so a pull request can forge it (PR #14 Codex re-review): an orphan is `deletable` only when its real path lies in the output folder (`tokens-dist/` under the root's real path, never where a link leads) and it starts with the kit's marker (`KIT_OUTPUT_MARKER`, `/* Generated by izzy-ds `, the banner `tokens-dist/css/aliases.css` carries; read without following a link). Any other listed one, and any path the registry lists under `orphans`, is `unowned`: never removed, kept on the registry the build writes under `orphans` while its file exists (`withRegistryOrphans`; freshness compares the registry with the same list, and reports each), returned by `runBuild` and printed by `izzy-ds build` as `<path> is listed in tokens-dist/registry.json but izzy-ds can't tell it wrote it; delete it if it's stale`. Only the tokens generator's `aliases.css` carries the marker: the web adapter's token outputs (`tokens-dist/css/tokens.css`, `tailwind.css`, `themes.json`) write no header (Plan 4's Global Constraints), so their orphans are report-only. A listed orphan that is a link, or lies under a linked folder, is now reported rather than refusing the build.
- In a consumer it writes what the consumer-role generators produced and removes no orphans: the only registry there is the synced one under `homeLayout(config).registryRoot`, which lists the home's files, and `sync` owns those.

- [ ] **Step 1: Write the failing tests**

`run-build.test.ts`, on a fixture copy with `createTokensGenerator(() => [fixtureAdapter])`:
- `writes every output in order`: `written` deep-equals:

```ts
['tokens-dist/fixture/fixture-a-dark.css', 'tokens-dist/fixture/fixture-a-light.css', 'tokens-dist/fixture/fixture-b-dark.css',
 'tokens-dist/fixture/fixture-b-light.css', 'tokens-dist/css/aliases.css', 'tokens-dist/registry.json', 'DESIGN.md', '.impeccable/design.json']
```

  `loadRegistry(root).generated.web` deep-equals the aliases CSS path plus the four fixture CSS paths, sorted.
- `keys aliases.css on outputs, not platforms.web`, each on a fresh copy:
  - A tokens-only home (`{ ...config, role: 'home', platforms: {}, outputs: ['web'] }`): `written` deep-equals the eight paths above, so it includes `tokens-dist/css/aliases.css`.
  - No web output (`{ ...config, role: 'home', platforms: {}, outputs: [] }`): `written` deep-equals `['tokens-dist/registry.json', 'DESIGN.md', '.impeccable/design.json']`, and `loadRegistry(root).generated.web` deep-equals `[]`.
- Review Focus 2, `is byte-identical across runs and key orders`. Build a copy twice; build a second copy whose token files have every object's keys reversed (rewritten with a helper). Every output file is identical across all three, compared with `Buffer.compare(...) === 0`.
- `keeps DESIGN.md prose`: a pre-existing `DESIGN.md` with `## Overview\n\nOur prose.\n` still ends with exactly that after the build.
- `refuses before writing anything`. Each case asserts the error class shown, and that a recursive listing of the copy is unchanged:
  - a generator returning `../escape.txt`: `BuildError`
  - two generators returning `tokens-dist/x.txt`: `BuildError` whose message names both generators
  - an output path `src/x.css`: `BuildError`
  - a DESIGN.md name collision, adding semantic colour `focus.text.default` to both appearance files: `NameCollisionError` with `platform: 'design-md'` and `[...names].sort()` deep-equal to `['color.text.default', 'focus.text.default']`
  - a platform name collision, adding semantic colour `color.text-default` to both appearance files: `NameCollisionError` with `[...names].sort()` deep-equal to `['color.text-default', 'color.text.default']`
  - `outputs: ['web', 'ios']` with no `ios` output registered: `BuildError`
- `removes orphans`: `tokens-dist/css/aliases.css` (marked) is removed once `tokens/aliases.json` is gone, and a listed `tokens-dist/fixture/fixture-c-light.css` carrying the marker is removed; a forged registry listing `tokens-dist/../src/team.css` is refused (not a repo path), and a listed unmarked `tokens-dist/team-notes.md`, a `tokens-dist/link.css` link to a marked file outside `tokens-dist/`, a path outside `tokens-dist/`, and orphans that are links or under linked folders are reported in `unowned` and never removed.
- `runs only the generators for the role`, with `gens = [createTokensGenerator(() => [fixtureAdapter]), consumerStub]`, where `consumerStub = { name: 'consumer-stub', roles: ['consumer'], generate: async () => [{ path: 'tokens-dist/consumer.txt', contents: 'x\n' }] }`:
  - Role `consumer` (`{ ...config, role: 'consumer', outputs: [] }`), on a copy whose `tokens/` was removed: `written` deep-equals `['tokens-dist/consumer.txt']` and `removed` deep-equals `[]`.
  - Role `home`: `written` doesn't contain `tokens-dist/consumer.txt`.
  - Role `both`: `written` is the eight paths above followed by `tokens-dist/consumer.txt`.
- `validates outputOptions before generating`: with `outputOptions: { web: { extra: 1 } }`, `runBuild` rejects with `ConfigError` whose `field` is `outputOptions.web` and whose message contains `outputOptions.web`. `fixtureOutput.generate` is never called (spy), and the copy is unchanged.
- `passes the parsed outputOptions to generate`: a stub adapter with `outputOptionsSchema: z.strictObject({ n: z.number().default(1) })` and no `outputOptions.web` records `config.outputOptions.web` deep-equal to `{ n: 1 }`.
- `names that collide only across DESIGN.md sections build`: add `typography.label` (typography) and `letter-spacing.label` (semantic dimension) to the fixture; `runBuild` succeeds.
- `omits aliases.css when the web alias map is empty`: with `tokens/aliases.json` set to `{ "version": 1, "web": {} }`, `written` doesn't contain `tokens-dist/css/aliases.css`.
- `is listed in generators`: `generators`, imported from `src/build/generators.ts`, contains `tokensGenerator`.

`test/cli/build.test.ts`, using `buildCommand` with injected generators:
- returns `0` and `out` receives exactly `izzy-ds build: wrote 8 files`; after an orphan is removed, the line is `izzy-ds build: wrote 8 files, removed 1`;
- a config with `"lvl": 1` returns `2`, `err` names `lvl`, and `err` has no line starting with `    at `.
- a config with `"outputOptions": { "web": { "extra": 1 } }` returns `2` and `err` names `outputOptions.web`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/build/run-build.test.ts test/cli/build.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- In `src/build/generators.ts`, import `tokensGenerator` and add it to the array literal.
- Add `register(program)` for `build` to `src/cli/program.ts`.
- `buildCommand`:
  - On success writes one line to `out`: `izzy-ds build: wrote <n> files`, with `, removed <m>` appended when `m > 0`, and returns `0`.
  - Maps `ConfigError`, `TokenSourceError`, `KitFileError`, `NameCollisionError`, `UnsafePathError`, `DesignMdError`, `HarnessError` and `BuildError` to one `izzy-ds build: <message>` line on `err` and exit `2`.
  - Any other error also exits `2`, with its message only.

- [ ] **Step 4: Run the tests, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/generator.ts src/build/run-build.ts src/build/generators.ts src/cli/commands/build.ts src/cli/program.ts test/build/run-build.test.ts test/cli/build.test.ts
git commit -m "feat(build): add the tokens generator and izzy-ds build"
```

### Task 10: Token-source and freshness core checks

**Files:**
- Create: `src/tokens/source-check.ts`, `src/build/freshness.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/build/freshness.test.ts`, `test/tokens/source-check.test.ts`

**Interfaces:**
- Consumes: Task 3 `loadTokenSource`, `SOURCE_INVALID`; Task 8 `sidecarGeneratedPart`; Task 9 `generateAll`, `findOrphans`; Plan 0 `CoreCheck`, `CheckUnitResult`, `Generator` (its `checkedElsewhere` flag), `homeLayout`.
- Produces:

```ts
export const tokenSourceCheck: CoreCheck;   // name 'tokens-source', stage 'spec'
export const freshnessCheck: CoreCheck;     // name 'freshness', stage 'freshness'
export function checkFreshness(root: string, config: Config, gens?: readonly Generator[]): Promise<CheckUnitResult[]>;
```

Units and rules:
- `tokens-source` calls `loadTokenSource(ctx.root, homeLayout(ctx.config).tokens)` and returns one unit, `core:tokens:source`:
  - `pass` when it succeeds;
  - `error` with `detail` set to the `TokenSourceError` message (file and path included) when it fails;
  - `[]` in a consumer, without reading anything.
  - It doesn't use `homeCheck`, because it is the check that reports the source error.
- `freshness`:
  - Every generator for the role runs (each `generate()` is pure and writes nothing), but bytes are compared only for those whose `checkedElsewhere` isn't `true` (Plan 0 `Generator`). A checked-elsewhere generator yields no units: another check reports its staleness. There is no by-name rule.
  - The orphan check takes the union of every produced path, checked-elsewhere generators' included, so a file one of them produces is never an orphan. There is no `core:freshness:orphans` not-run unit. (Ruling, Plan 4 Task 16 W1: skipping those generators made orphans not-run in every home, so no strict home could exit 0.)
  - A checked-elsewhere generator that throws while producing its paths gives one `error` unit `core:freshness`, detail `generator "<name>": <its message>`. It never silently skips the orphan check.
  - Each produced file gives a unit `core:freshness:<path>`, which is `pass` when the disk bytes equal the generated bytes.
  - The file at `homeLayout(config).sidecar` is the one exception (spec §9.3: freshness ignores `components` and `narrative`). Its unit is `pass` when `sidecarGeneratedPart` of the disk file deep-equals that of the generated file; a `null` from the disk file is stale.
  - Otherwise it is `fail` with finding `{ rule: 'core/stale-output', scope: 'core', stage: 'freshness', file: <path>, message: '<path> is out of date; run izzy-ds build' }`, or `'<path> is missing; run izzy-ds build'` when the file is absent.
  - Each orphan gives a `fail` unit `core:freshness:<path>` with finding `{ rule: 'core/orphaned-output', scope: 'core', stage: 'freshness', file: <path>, message: '<path> is no longer generated; run izzy-ds build' }`, or, for one the build can't tell it wrote (`unowned`), `<path> is listed in tokens-dist/registry.json but izzy-ds can't tell it wrote it; delete it if it's stale`.
  - When generation throws a `TokenSourceError`, the result is one `not-run` unit `core:freshness` with `detail: SOURCE_INVALID`. Any other throw is one `error` unit `core:freshness` with the message as `detail`.
  - In a consumer, `generateAll` yields only consumer-role generators, so the units cover just their files and there are no orphan units; with none registered the result is `[]`. Verifying `.izzy-ds/home/**` digests is Plan 3's.

- [ ] **Step 1: Write the failing tests**

Each test runs on a fixture copy built in `beforeEach` with `runBuild(root, config, gens)`, where `gens = [createTokensGenerator(() => [fixtureAdapter])]`. It calls `checkFreshness(root, config, gens)`, because Plan 1's real `adapters` array is empty.

- `all pass right after a build` (units: 8, all `pass`).
- `an edited registry fails one unit` with rule `core/stale-output` and `file: 'tokens-dist/registry.json'`.
- `a deleted DESIGN.md fails as missing`.
- `editing only DESIGN.md prose still passes`.
- `editing only sidecar components, narrative or formatting still passes`: rewrite `.impeccable/design.json` with `JSON.stringify(x)` (no indentation), a different `components` array, an added `narrative` and an added `generatedAt`. Its unit stays `pass`.
- `editing the sidecar's extensions or title fails`: change `extensions.nameMap['color.text.default']`, then separately `title`. Each gives `fail` with rule `core/stale-output` and `file: '.impeccable/design.json'`.
- `an orphan fails`: unit `core:freshness:tokens-dist/fixture/fixture-c-light.css` with rule `core/orphaned-output` (Task 9's orphan setup).
- Checked-elsewhere generators. Each case passes `elsewhereStub = { name: 'elsewhere-stub', checkedElsewhere: true, generate }` to `checkFreshness` only:
  - `tokens-dist/elsewhere.txt` is on disk with other bytes and listed in the registry's `generated.web`. The stub runs once, the units are the same 8, and none names `tokens-dist/elsewhere.txt`: it is neither compared nor an orphan.
  - A real orphan (Task 9's setup) is still named beside the stub.
  - A stub that throws gives exactly `[{ unit: 'core:freshness', outcome: 'error', detail: 'generator "elsewhere-stub": <message>' }]`.
- `invalid tokens make freshness not-run and the source check error`.
- `in a consumer, tokens-source returns [] and freshness covers only consumer-role generators`: with Task 9's `consumerStub` added to `gens` and a consumer config, after `runBuild`, `checkFreshness` returns exactly one `pass` unit, `core:freshness:tokens-dist/consumer.txt`.
- `are listed in coreChecks`: `coreChecks`, imported from `src/check/core-checks.ts`, contains `tokenSourceCheck` and `freshnessCheck`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/build/freshness.test.ts test/tokens/source-check.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement both checks and list them in `coreChecks`**

In `src/check/core-checks.ts`, import `tokenSourceCheck` and `freshnessCheck` and add both to the array literal.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/build/freshness.test.ts test/tokens/source-check.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/source-check.ts src/build/freshness.ts src/check/core-checks.ts test/build/freshness.test.ts test/tokens/source-check.test.ts
git commit -m "feat(check): add token-source and freshness core checks"
```

### Task 11: Expected-output tests

**Files:**
- Create: `src/tokens/expected-output.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/tokens/expected-output.test.ts`

**Interfaces:**
- Consumes: Tasks 3–4, including Task 3 `homeCheck`.
- Produces:

```ts
export const EXPECTED_DIR = 'tokens/tests';
export interface ExpectedCase { file: string; brand: string; appearance: string; tokens: Record<string, unknown> }
export function loadExpectedCases(root: string): Promise<ExpectedCase[]>;   // absent dir → []; invalid → KitFileError
export function compareExpected(set: ResolvedSet, cases: ExpectedCase[]): CheckUnitResult[];
export const expectedOutputCheck: CoreCheck;
  // homeCheck('tokens-expected-output', 'spec', 'core:expected', (ctx, source) => …loadExpectedCases(ctx.root) + compareExpected(source.set, …))
```

The file schema (zod `strictObject`) is `{ version: 1, cases: { brand, appearance, tokens: Record<tokenName, value> }[] }` with at least one case. Comparison rules:
- A `color` expectation written as `#rrggbb` or `#rrggbbaa` matches when it equals `toHex(resolved)`.
- Any other expectation must deep-equal the resolved DTCG value, regardless of key order.

There is one unit per permutation, `core:expected:<brand>/<appearance>`:
- `pass`, or `fail` with one finding per mismatch: `{ rule: 'core/expected-output', file: <test file>, symbol: '<brand>/<appearance>', snippet: <token>, message: '<token> in <brand>/<appearance> is <actual>, expected <expected>' }`.
  - `<actual>` is `toHex(resolved)` for a hex expectation, otherwise `JSON.stringify` of the resolved value.
- A permutation with no case is `not-run` with `detail: 'no expected-output test for <brand>/<appearance>'`.
- Several cases for one permutation, in one file or several, merge into its one unit. A token pinned by more than one of them is a `fail` finding with message `<token> in <brand>/<appearance> is pinned more than once`.
- An unknown token is a `fail` in its permutation's unit. A case naming an unknown brand or appearance is a `fail` unit `core:expected:<brand>/<appearance>` with message `<file> tests unknown permutation <brand>/<appearance>`.
- Directory listing uses `fs.readdir` on `resolveInside(root, EXPECTED_DIR)`. Files are `*.json`, sorted.

- [ ] **Step 1: Write the failing tests**

- `the fixture passes in all four permutations`.
- `a changed expectation fails`: `color.text.default` set to `#333334` in fixture-a/light gives a fail whose message is exactly `color.text.default in fixture-a/light is #333333, expected #333334`.
- `a dimension expectation compares DTCG values`: `{ unit: 'px', value: 12 }` for `space.inline.md` passes.
- `an unknown token fails`; `an unknown brand fails`.
- `a permutation without a case is not-run` (remove the fixture-b/dark case).
- `cases for one permutation merge`: split the fixture-a/light case across `core.json` and a second file `extra.json`. The result is still one `pass` unit `core:expected:fixture-a/light`.
- `a token pinned twice in one permutation fails`: the same split, with `color.text.default` in both files, gives a `fail` whose message is `color.text.default in fixture-a/light is pinned more than once`.
- `an invalid file is one error unit naming the file and field`: unit `core:expected`, with `detail` starting `tokens/tests/core.json: `.
- `no tests directory gives four not-run units`.
- `is listed in coreChecks`: `coreChecks`, imported from `src/check/core-checks.ts`, contains `expectedOutputCheck`.

The consumer guard and the `TokenSourceError` mapping are `homeCheck`'s and tested in Task 3.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/expected-output.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement and list `expectedOutputCheck` in `coreChecks`**

Build it with `homeCheck`, so a consumer gets `[]`, an invalid token source gives one `not-run` unit `core:expected`, and a `KitFileError` one `error` unit. In `src/check/core-checks.ts`, import it and add it to the array literal.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/expected-output.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/expected-output.ts src/check/core-checks.ts test/tokens/expected-output.test.ts
git commit -m "feat(check): verify pinned token values in every permutation"
```

### Task 12: Contrast in every permutation

**Files:**
- Create: `src/tokens/contrast.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/tokens/contrast.test.ts`

**Interfaces:**
- Consumes: Tasks 3–4, including Task 3 `homeCheck` and Task 4 `toSrgb`, `contrastRatio`; `CoreCheckContext.config.a11yLevel`.
- Produces:

```ts
export const CONTRAST_PATH = 'tokens/contrast.json';
export type ContrastUse = 'body' | 'large-text' | 'ui';
export interface ContrastPair { foreground: string; background: string; use: ContrastUse }
export const THRESHOLDS: Record<'AA' | 'AAA', Record<ContrastUse, number>>;   // values in Global Constraints
export function loadContrastPairs(root: string): Promise<ContrastPair[] | null>;   // absent → null; invalid schema → KitFileError
export function checkContrast(set: ResolvedSet, pairs: ContrastPair[], level: 'AA' | 'AAA'): CheckUnitResult[];
export const contrastCheck: CoreCheck;
  // homeCheck('tokens-contrast', 'spec', 'core:contrast', (ctx, source) => …loadContrastPairs(ctx.root) + checkContrast(source.set, …, ctx.config.a11yLevel))
```

The file schema is `{ version: 1, pairs: ContrastPair[] }` with at least one pair. `loadContrastPairs` validates only that schema, because it has no token set.

`checkContrast` checks the tokens. Both tokens of a pair must be non-primitive `color` tokens of the set. A pair that fails this gives one `error` unit `core:contrast:<fg>~<bg>`, with `detail: 'tokens/contrast.json: pairs[<i>].<foreground|background>: <name> is not a semantic or component colour token'`, and no other units.

Otherwise there is one unit per permutation and pair, `core:contrast:<brand>/<appearance>:<fg>~<bg>`:
- A `fail` finding is `{ rule: 'core/contrast', file: 'tokens/contrast.json', symbol: '<fg>~<bg>', snippet: '<fg> on <bg> @ <brand>/<appearance>', message }`.
- The message reads `<fg> on <bg> is <ratio floored to 2 dp>:1 in <brand>/<appearance>; <use> needs <threshold>:1 (WCAG 2.2 <level>)`.
- A background with alpha < 1 fails with `background <bg> is translucent; contrast needs an opaque surface`.
- An absent file gives one `not-run` unit `core:contrast` with `detail: 'tokens/contrast.json is missing; strict needs the pairs it declares (see the setup guide)'` (W1 Next.js run: it said "declares no pairs", which reads as an empty file; an empty `pairs` list is a schema error).

- [ ] **Step 1: Write the failing tests**

- `the fixture's eight units pass`.
- Review Focus 5, each on one-permutation literal sets:
  - `#767676` on `#ffffff` passes for `body`.
  - `#777777` fails for `body` with a message containing `4.47:1` and `body needs 4.5:1 (WCAG 2.2 AA)`, and passes for `large-text`.
  - `#959595` fails for `ui` (`2.99:1`); `#949494` passes for `ui`.
  - At `AAA`, `#767676` fails for `body` (`needs 7:1`).
  - Black at alpha 0.5 on white fails for `body` with `3.97:1`, and passes for `large-text`.
  - A translucent background fails with the translucent message.
- `a pair naming a primitive is an error unit naming the field`: foreground `palette.neutral.950` on `color.surface.default` gives exactly one unit, `core:contrast:palette.neutral.950~color.surface.default`, with outcome `error` and a `detail` containing `pairs[0].foreground`.
- `an invalid contrast.json is one error unit`: `pairs: []` gives one `error` unit `core:contrast` whose `detail` starts `tokens/contrast.json: `.
- `no contrast.json is one not-run unit`.
- `is listed in coreChecks`: `coreChecks`, imported from `src/check/core-checks.ts`, contains `contrastCheck`.

The consumer guard and the `TokenSourceError` mapping are `homeCheck`'s and tested in Task 3.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/contrast.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement and list `contrastCheck` in `coreChecks`**

- Build it with `homeCheck`, so a consumer gets `[]`, an invalid token source gives one `not-run` unit `core:contrast`, and a `KitFileError` one `error` unit.
- Measure with `contrastRatio(toSrgb(fg), toSrgb(bg))`, which already composites the foreground over the background; don't composite again. A background with alpha < 1 fails with the translucent message before measuring. Compare the unrounded ratio with `>=`.
- In `src/check/core-checks.ts`, import `contrastCheck` and add it to the array literal.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/tokens/contrast.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/contrast.ts src/check/core-checks.ts test/tokens/contrast.test.ts
git commit -m "feat(check): verify WCAG contrast pairs in every permutation"
```

### Task 13: DESIGN.md lint and round trip

**Files:**
- Create: `src/tokens/design-md/check.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/tokens/design-md-check.test.ts`

**Interfaces:**
- Consumes: Task 3 `homeCheck`; Task 5 `tokenToolIssues`; Task 9 `designMdOutputs`; Task 7 `Projection`; Plan 0 `homeLayout`; `lint` and `DtcgEmitterHandler` from `@google/design.md/linter`.
- Produces:

```ts
export function designMdUnits(content: string, projection: Projection, toolIssues: CompatIssue[], file: string): CheckUnitResult[];
  // file: the DESIGN.md path findings name, homeLayout(config).design
export const designMdCheck: CoreCheck;
  // homeCheck('tokens-design-md', 'spec', 'core:design-md', (ctx, source) => …)
```

`designMdCheck` is built with `homeCheck`, so a consumer gets `[]` and an invalid token source gives one `not-run` unit `core:design-md`. Its `run` gets `{ designMd, projection }` from `designMdOutputs(ctx.root, source, homeLayout(ctx.config))`, which lints the generated content rather than a possibly stale file, and returns `designMdUnits(designMd, projection, await tokenToolIssues(), homeLayout(ctx.config).design)`. The units:

- `core:design-md:lint`:
  - `fail` with one finding per `severity: 'error'` lint finding: `{ rule: 'core/design-md-lint', file, symbol: <finding.path>, snippet: <finding.rule>, message: '<rule>: <message>' }`.
  - Warnings and infos never fail. Verified: `missing-primary` warns on any system without a `primary` colour, which izzy-ds names don't have.
- `core:design-md:round-trip`: export with `new DtcgEmitterHandler().execute(lint(content).designSystem)`. It must be `success`, and `data` must match the projection exactly:
  - every `colors` key has `data.color[key].$value.hex === hex`;
  - every `spacing` and `rounded` key has `{ value, unit }` equal to the parsed dimension string;
  - every `typography` key has its five properties equal;
  - there are no extra keys.
  - A mismatch is a `fail` with rule `core/design-md-round-trip`, `file`, `symbol: '<section>.<key>'` and a message naming both values.
- Both units are `error` with the issues in `detail` when `toolIssues` is non-empty.

Verified on 0.4.0:
- `lint(content)` returns `{ findings[{ severity, path, message, rule }], summary, designSystem }`.
- The emitter matches CLI `export --format dtcg` output.
- `data` has the groups `color`, `spacing`, `rounded` and `typography`.
- Hex is lowercased, and 8-digit hex is kept.
- `components` isn't exported, so components are covered by lint `broken-ref`.
- Import from `@google/design.md/linter` only: the package root is the CLI entry.

- [ ] **Step 1: Write the failing tests**

Unit tests call `designMdUnits(content, projection, [], 'DESIGN.md')`, with `content` and `projection` from `designMdOutputs` on a fixture copy.

- `the fixture passes both units`.
- `a broken component reference fails lint`: replace `{colors.action-primary}` with `{colors.nope}` in the content. The result is one finding with `file: 'DESIGN.md'`, `snippet: 'broken-ref'` and `symbol: 'components.button-primary'`.
- `warnings alone pass`: on the unchanged fixture content, `lint(content).findings` includes a `severity: 'warning'` finding with rule `missing-primary`, and `core:design-md:lint` is `pass`.
- `a drifted value fails the round trip`: content with `"text-default": "#333334"` against the fixture projection gives `symbol: 'colors.text-default'`, and a message containing `#333334` and `#333333`.
- `a missing key fails the round trip`.
- `tool mismatches make both units error`: pass `[{ tool: '@google/design.md', expected: '0.4.0', installed: '0.3.0' }]`.
- `is listed in coreChecks`: `coreChecks`, imported from `src/check/core-checks.ts`, contains `designMdCheck`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/tokens/design-md-check.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement and list `designMdCheck` in `coreChecks`**

In `src/check/core-checks.ts`, import `designMdCheck` and add it to the array literal.

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tokens/design-md/check.ts src/check/core-checks.ts test/tokens/design-md-check.test.ts
git commit -m "feat(check): lint DESIGN.md and verify its round trip"
```
