# Plan 2 — Specs and the `check` engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Parse and validate component and pattern specs, generate `specs/index.md`, and build `izzy-ds check`. That covers stages and tiers, one dependency graph that decides both selection and caching, the one baseline, review attestations, and `izzy-ds attest`.

**Architecture:** `src/spec/` turns spec Markdown into Plan 0's `Spec` and validates it against the registry, the repo and each adapter's token usage. `src/check/` holds the orchestrator `runCheck`, the dependency graph, the rendered-result cache, the baseline and attestations. Adapters, core checks, generators and the token resolver are reached only through registry arrays (`adapters`, `coreChecks` and `generators` from Plan 0, plus `tokenResolvers`, also from Plan 0). Tests therefore run on stub adapters and stub core checks, and nothing here imports Plan 1 or a real adapter.

**Tech Stack:** Node ≥ 22.20, with `path.posix.matchesGlob` (stable since 22.20); config globs expand through Plan 0's `expandRepoGlobs`, which walks the repo with `fs.promises.readdir` (never entering a symlinked directory, `node_modules` or the root's `.git`) and matches each file with `path.posix.matchesGlob`. Config globs never reach `fs.promises.glob`. TypeScript 7.0.2, Vitest 5.0.5, zod 4.6.7 (`z.strictObject`, `z.partialRecord`), yaml 2.9.1 (`parse` with `maxAliasCount: 0` and `uniqueKeys: true`), commander 15.0.0. The `git` CLI is used only for `--changed` and `--base`. No new dependencies.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md` (§6.1–6.4, §7.1 except the platform rules, §7.5, and the CI half of §7.6). Builds on `docs/plans/2026-10-26-plan-0-foundations.md`.

## Global Constraints

- Every Plan 0 Global Constraint applies: writes go through `safe-fs`, stored paths are repo-relative POSIX, exit codes are 0/1/2, and outcome, level and tier names are exact. No invented data.
- Plan 0 names and types are consumed and never redefined, including the per-platform `components`, `galleries` and `translations` globs, `tokenResolvers`, `homeLayout`/`HOME_DIR`/`HomeLayout` with its `sidecar` field (`src/core/layout.ts`), and `isRepoPath(p)` and `toRepoPath(root, abs, pathImpl = path)`, which throws `UnsafePathError` for a path outside `root` (`src/core/safe-fs.ts`).
- No Plan 0 file is modified except the designated append points. A plan registers by editing the array literal in the registry file (`src/build/generators.ts`, `src/check/core-checks.ts`, `src/adapters/index.ts`, `src/core/token-resolvers.ts`, `src/core/trust-executables.ts`), and the registry file imports the plan's exported item. Importing a plan module never registers anything. Those registry files and `src/cli/program.ts` (one `register` call per command) are the only Plan 0 files other plans modify. Plan 2 edits `generators.ts` (Task 3), `core-checks.ts` (Tasks 6 and 14) and `program.ts` (Tasks 12 and 13).
- Every path Plan 2 stores (baseline identities, attestation contexts, the last report) passes Plan 0 `isRepoPath`.
- `RunCheckOptions.platforms` (CLI `--platform <p...>`, or `--core-only` for `[]`) narrows every per-platform step: adapter preparation, compat, per-platform spec units, the source and rendered stages and the active policy scopes. An unselected platform gets no unit, no adapter call and no synthetic `<p>:none`. The one exception is attestations (Task 14): they're core units whose context spans every built platform, so their graph may ask an unselected adapter for its read-only `dependencies()`.
- An adapter whose `hosts` doesn't include `process.platform` is off-host. Its options are still validated, but none of its methods is called and its tools are never compared. Every unit it would produce (source, rendered and spec-stage token usage) is `not-run` with `requires: 'ci-environment'` and detail `runs on <hosts>`.
- Spec format identifiers are exactly `izzy-ds/component@1` and `izzy-ds/pattern@1`.
- Required prose sections are `##` headings, exactly and in this order: `Purpose`, `Anatomy`, `Variants and states`, `Accessibility`, `Internationalisation`, `Platform mapping`, `Do's and don'ts`. Patterns use the same seven.
- Spec `status` is `draft | stable | deprecated`. Fixture kinds are `pseudo-long`, `pseudo-rtl`, `real-locales`, `largest-text`, `dark`, `edge-inputs`.
- A spec name matches `^[A-Z][A-Za-z0-9]*$`. Its file is `specs/components/<kebab>.md` or `specs/patterns/<kebab>.md`, where `<kebab>` is `kebabName(name)`.
- Fixed paths: `specs/index.md` (generated), `.izzy-ds/baseline.json`, `.izzy-ds/reviews/<kebab>.json`, `.izzy-ds/cache/` (local only; Plan 3's install adds it to the project's `.gitignore`).
- `check` writes only under `.izzy-ds/cache/`, plus `.izzy-ds/baseline.json` with `--update-baseline` or `--accept`. `attest` writes only `.izzy-ds/reviews/<kebab>.json`.
- `error` outcomes are never baselineable. The baseline grows only through `--accept <id> --reason "<who decided>: <why>"`, and `--update-baseline` only removes.
- `--update-baseline` prunes only scopes that ran successfully in that run. The edit tier never prunes, and neither does a run that exits 2.
- CI scope always comes from the graph. `--changed` exits 2 when `isCI(io.env)` is true (Plan 0; `CI=false` and `CI=0` are not CI), and `--base <ref>` is the form CI uses.
- A failure while computing changed files exits 2. It is never treated as "nothing changed".
- `check` never installs or downloads anything. The code in `src/check` and `src/spec` spawns only `git`; adapters spawn only their pinned tools. Spec and config data never become commands, and every path read from a spec or a glob must resolve inside the repo.
- A cached rendered result is reused only when the digest of every reachable graph input, the tier, the tool versions and `compat.json` are all unchanged. It is never reused on a platform whose `dependencies()` returned `null`, never while git tracks any file under a `.izzy-ds/cache/` or the cache's path holds a symlink, and in CI only with `IZZY_DS_TRUST_CACHE=1`.
- Every non-`draft` spec that lists a platform this repo builds needs a fresh review attestation.
- Usage errors on `check` and `attest` (bad flag, bad value, flag conflict) exit 2.

## Review Focus

1. **Spec files with CRLF line endings, a UTF-8 BOM, or `---` / `## Purpose` inside a fenced code block.** They should parse exactly like the LF file, and fences should be ignored. Tests: Task 1.
2. **Spec or glob data pointing outside the repo** (`implementations.web: ../../x`, `/etc/x`, a symlinked spec or component file that resolves outside). This should be a problem naming the field or file, and the target should never be read. Tests: Tasks 1, 2, 5, 6.
3. **Changes that aren't file edits:** a tool version bump, a `compat.json` change, a different tier, or a file deleted from an import closure. The cache should not be reused. Tests: Tasks 5, 11.
4. **`built-from` cycles (`A → B → A`, `A → A`) and dangling children.** Every traversal (graph expansion, allowlist attribution, attestation children) should terminate, and each cycle should be reported once. Tests: Tasks 5, 6, 7, 13.
5. **Git trouble:** git missing, not a repo, a shallow clone without the base ref or without a merge base, or a ref starting with `-`. The command should exit 2 with git's first error line (or a fixed message when git prints none) and never fall back to an empty change set. Tests: Task 12.

## Task Order

- Task 1, then Task 4. This is serialized on purpose: Task 4 imports `SPEC_NAME` from Task 1, and they share nothing else. Task 4 owns the shared test support and `CommandIO`.
- After Task 4, in parallel: Task 2 (needs 1 and 4), Task 5 (needs 4 only), Task 8 and Task 9 (each needs 4 only).
- Task 3 needs Task 2.
- Then three parallel streams:
  - 6 → 7. Task 6 needs Tasks 2, 3 and 5.
  - 10 → 11 → 12. Task 10 needs Tasks 2, 5 and 8. Task 11 also needs Task 9.
  - 13 → 14. Task 13 needs Tasks 2 and 5. Task 14 also needs Task 8.
- Shared files: `src/check/core-checks.ts` (Tasks 6 and 14), `src/cli/program.ts` (12 and 13), `src/spec/integrity.ts` (6 and 7), `src/check/run.ts` (10 and 11, same stream). Each cross-stream conflict is a one-line rebase.

---

### Task 1: Spec parser and spec templates

**Files:**
- Create: `src/spec/parse.ts`, `templates/specs/component.md`, `templates/specs/pattern.md`
- Create (test inputs): `test/fixtures/specs/components/button.md`, `test/fixtures/specs/patterns/form-row.md`
- Test: `test/spec/parse.test.ts`

**Interfaces:**
- Consumes: `Spec`, `Platform` (Plan 0 `seams.ts`, `types.ts`), `isValidTokenName` (Plan 0 `names.ts`), `isRepoPath` (Plan 0 `safe-fs.ts`).
- Produces (`src/spec/parse.ts`):

```ts
export const SPEC_FORMATS = { component: 'izzy-ds/component@1', pattern: 'izzy-ds/pattern@1' } as const;
export const REQUIRED_SECTIONS = ['Purpose', 'Anatomy', 'Variants and states', 'Accessibility',
  'Internationalisation', 'Platform mapping', "Do's and don'ts"] as const;
export const FIXTURE_KINDS = ['pseudo-long', 'pseudo-rtl', 'real-locales', 'largest-text', 'dark', 'edge-inputs'] as const;
export const SPEC_NAME = /^[A-Z][A-Za-z0-9]*$/;   // Task 4 imports it
export class SpecError extends Error {            // new SpecError(file, field, message, line?)
  constructor(file: string, field: string, message: string, line?: number);
  readonly file: string; readonly field: string; readonly line?: number;
}
export function kebabName(name: string): string;              // 'TextField' → 'text-field'
export function parseSpec(text: string, file: string): Spec;   // file is repo-relative POSIX; throws SpecError
```

Frontmatter rules (§15 leaves schema detail to the builder; these are the decisions). Unknown keys fail at every level (`z.strictObject`).

| Key | Rule |
|---|---|
| `spec` | `SPEC_FORMATS` value. Any other `izzy-ds/...@N` gets the message "unsupported spec format <v>; run izzy-ds migrate" |
| `name` | `SPEC_NAME`, and `basename(file, '.md') === kebabName(name)` |
| `status` | `draft \| stable \| deprecated` |
| `platforms` | Non-empty, unique, subset of `web, ios, android` |
| `built-from` → `builtFrom` | Unique `SPEC_NAME`s, default `[]`. Patterns need at least one |
| `tokens` | `z.partialRecord` over platforms. Keys ⊆ `platforms`, and every listed platform has an entry (possibly `[]`). Values are unique and pass `isValidTokenName` |
| `states` | Non-empty, unique, `^[a-z][a-z0-9-]*$` |
| `a11y` | Components require a non-empty `role`. Patterns may not have `role`. `min-target` → `minTarget`: keys ⊆ `platforms`, value `^\d+(\.\d+)?(px\|pt\|dp)$` with `px` for web, `pt` for ios, `dp` for android |
| `i18n` | Required for both kinds: `expansion` `^\d{1,3}%$` and a non-empty `rtl` |
| `implementations` | Every listed platform has an entry. Each path passes Plan 0 `isRepoPath` and also has no NUL and no empty or `.` segment |
| `fixtures` | Unique subset of `FIXTURE_KINDS`, default `[]` |

Body rules. They run in this order, and a body error reports only the first rule that fails:
- **Rule 1, structure.** The seven `REQUIRED_SECTIONS` are level-2 ATX headings, each exactly once and in order. Other `##` sections may appear anywhere. A heading matches when its trimmed text equals the section name case-insensitively, with `’` read as `'`. Problems: `missing: <section>`; `duplicate: <section>` for each extra occurrence; `out of order: <section>` for a present section whose first occurrence comes after that of a section later in the list (walk the first occurrences in document order and flag any whose index is below the highest index seen so far).
- **Rule 2, content.** Every required section has non-blank text once HTML comments are stripped. Problem: `empty: <section>`.
- **Rule 3, mentions.** `Variants and states` names every `states` entry as a whole word (case-insensitive). `Anatomy` names every `built-from` entry. Problem: `doesn't mention: <word>`.
- A body error uses field `sections`. Its message holds every problem of the first failing rule, in document or list order, joined with `; `.

Templates: each lists every frontmatter key with a YAML comment and uses the placeholders `__NAME__`, `__ROLE__` (component only), `__COMPONENT__` (pattern only: one composed component), `__WEB_IMPLEMENTATION__`, `__IOS_IMPLEMENTATION__` and `__ANDROID_IMPLEMENTATION__`. Each has `states: [default]` and `[]` token lists. Under each of the seven headings there's only an HTML comment repeating §6.2's description of that section. Templates hold no example content.

- [ ] **Step 1: Write the failing tests**

The fixtures copy §6.2's frontmatter. Each starts with the YAML comment `# test input: design §6.2 example`. The android path is completed as `designsystem/src/main/kotlin/designsystem/Button.kt`. `form-row.md` is a pattern built from `[TextField]` with web only. Each fixture body has one short sentence per section that names the states and the children.

- `parses the Button fixture`: deep-equals `{ kind: 'component', name: 'Button', status: 'stable', platforms: ['web','ios','android'], builtFrom: ['Icon','Spinner'], tokens: { web: [...], ios: [...], android: [...] }` (each the four tokens from §6.2), `states: ['default','hover','focus','pressed','disabled','loading'], a11y: { role: 'button', minTarget: { web: '24px', ios: '44pt', android: '48dp' } }, i18n: { expansion: '40%', rtl: 'mirror-icon-only' }, implementations: { web: 'src/components/Button.tsx', ios: 'Sources/DesignSystem/Button.swift', android: 'designsystem/src/main/kotlin/designsystem/Button.kt' }, fixtures: [the six kinds], file: 'specs/components/button.md' }`.
- `parses the FormRow pattern fixture`: `kind: 'pattern'`, `builtFrom: ['TextField']`, `a11y` undefined.
- `CRLF and a leading BOM parse identically to LF` (Review Focus 1).
- `--- and ## Purpose inside ``` and ~~~ fences are ignored` (Review Focus 1).
- `a ~~~ line inside a ``` fence does not close it, and a ``` fence closes only on a ``` line at least as long`: a `## Purpose` heading between them is still ignored (Review Focus 1).
- Errors, asserting `field` (and `line` where given):
  - `spec: izzy-ds/component@2` → `spec`, and the message contains `izzy-ds migrate`.
  - Unknown key `built_from` → `built_from`. Unknown nested key `a11y.label` → `a11y.label`.
  - Duplicate `status` on YAML line 4 → `(frontmatter)`, `line === 5`.
  - A YAML alias → `(frontmatter)`, and the message contains `aliases`.
  - `tokens.web: [Color.x]` → `tokens.web.0`.
  - `platforms: [web, ios]` with only `tokens.web` → `tokens.ios`.
  - `implementations.web` of `../x`, `/etc/x`, `a\\b` or `a/./b` → `implementations.web` (Review Focus 2).
  - `min-target.web: 44pt` → `a11y.min-target.web`.
  - A component without a role → `a11y.role`. A pattern with a role → `a11y.role`. A pattern with `built-from: []` → `built-from`.
  - `name: button` → `name`. A file `specs/components/btn.md` with `name: Button` → `name`, and the message contains `button.md`.
  - A body missing Accessibility, with Anatomy after Variants and states → `sections`, and the message contains `missing: Accessibility` and `out of order: Anatomy`.
  - A body with Purpose twice → message contains `duplicate: Purpose`.
  - Purpose holding only `<!-- … -->` → message contains `empty: Purpose`.
  - Variants and states without the word `loading` → message contains `doesn't mention: loading`.
  - Anatomy without `Icon` → message contains `doesn't mention: Icon`.
- `kebabName`: `Button` → `button`, `TextField` → `text-field`, `IconButton2` → `icon-button2`, `EmptyState` → `empty-state`.
- `templates`: replace the placeholders with test inputs and parse. Expect a `SpecError` with field `sections` whose message is exactly the seven `empty: <section>` problems joined with `; `. This proves the frontmatter is valid and that guidance-only bodies never pass.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/spec/parse.test.ts`
Expected: FAIL, cannot resolve `src/spec/parse.js`.

- [ ] **Step 3: Implement `parseSpec` and `kebabName` in `src/spec/parse.ts`, and write both templates**

- Strip a leading `﻿` and turn `\r\n` into `\n`. Line 1 must be `---`, and the frontmatter ends at the next line that is exactly `---`.
- Parse with yaml 2.9.1: `parse(fm, { maxAliasCount: 0, uniqueKeys: true, prettyErrors: true })`. On a `YAMLParseError`, set `line = linePos[0].line + 1`. The `ReferenceError` "Alias resolution is disabled" maps to the aliases message.
- Validate with zod 4.6.7 (`z.strictObject`, `z.partialRecord(z.enum(['web','ios','android']), …)`, and `.superRefine` for cross-field rules). The field comes from the first issue, using the kebab key names, by the same rule as Plan 0 Task 4: for an `unrecognized_keys` issue it is `[...path, keys[0]].join('.')`, otherwise `path.join('.')`, and an empty field becomes `(root)`. (zod 4 reports an unknown key with the parent's `path` and the name in `keys`.)
- Scan the body line by line. A line with at most three leading spaces followed by three or more `` ` `` or `~` opens a fence; record that character and run length. While open, only a line of the same character, at least as long, with nothing after it but spaces, closes it.
- `kebabName` is `name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/spec/parse.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/spec/parse.ts templates/specs test/spec/parse.test.ts test/fixtures/specs
git commit -m "feat(spec): parse and validate component and pattern specs"
```

### Task 2: `loadSpecs`

**Files:**
- Create: `src/spec/load.ts`
- Test: `test/spec/load.test.ts`

**Interfaces:**
- Consumes: `parseSpec`, `SpecError` (Task 1); `makeRepo`, `removeRepo` (Task 4); `readTextSafe`, `resolveInside`, `toRepoPath`, `UnsafePathError` (Plan 0; `toRepoPath` throws `UnsafePathError` outside root). The home/consumer layout is Plan 0's `homeLayout` (`src/core/layout.ts`); callers pass its `specs` path as `specsDir`.
- Produces:

```ts
// src/spec/load.ts
export interface SpecProblem { file: string; field: string; line?: number; message: string }
export interface SpecLoadResult { specs: Spec[]; problems: SpecProblem[] }
export function loadSpecs(root: string, specsDir?: string): Promise<SpecLoadResult>;   // specsDir defaults to 'specs'
```

- [ ] **Step 1: Write the failing tests**

- `loadSpecs reads specs/components/*.md and specs/patterns/*.md sorted by name, and ignores specs/index.md and specs/foundations/`.
- `a malformed spec becomes a problem with file, field and line, and the other specs still load`.
- `a pattern-format file under components/ is a problem with field 'spec'`.
- `two files with the same name (a component FormRow under components/ and a pattern FormRow under patterns/) → both dropped, one problem with field 'name' naming both files`.
- `a missing specs dir gives { specs: [], problems: [] }`.
- `a spec file that is a symlink resolving outside the repo is a problem with field '(file)' and message 'resolves outside the repo', and is never read` (Review Focus 2).
- `loadSpecs(root, '.izzy-ds/home/specs') returns Spec.file values that start with '.izzy-ds/home/specs/'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/spec/load.test.ts`
Expected: FAIL, cannot resolve `src/spec/load.js`.

- [ ] **Step 3: Implement `loadSpecs`**

- List `<specsDir>/components` and `<specsDir>/patterns` with `fs.readdir` (non-recursive, `.md` only). `Spec.file` is `posix.join(specsDir, sub, entry)`. Read every file through `readTextSafe`, and turn each `SpecError` into a `SpecProblem`.
- An `UnsafePathError` becomes a problem with field `(file)` and the message `resolves outside the repo`. The text is Plan 2's own, since Plan 0 doesn't fix that error's message.
- After parsing, a spec whose `kind` doesn't match its directory (`component` under `components/`, `pattern` under `patterns/`) is a problem with field `spec`, and the spec is dropped.
- Two or more specs with the same `name` are all dropped, with one problem with field `name` whose message names every file. Its `file` is the first of them in sorted order.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/spec && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/spec/load.ts test/spec/load.test.ts
git commit -m "feat(spec): load and validate the specs directory"
```

### Task 3: `specs/index.md` generator

**Files:**
- Create: `src/spec/index-md.ts`
- Modify: `src/build/generators.ts`
- Test: `test/spec/index-md.test.ts`

**Interfaces:**
- Consumes: `loadSpecs` (Task 2); `homeLayout` (Plan 0 `src/core/layout.ts`), `markdownInline`, `Generator` (Plan 0).
- Produces:

```ts
export const INDEX_HEADER = '<!-- Generated by izzy-ds from specs/. Do not edit; run izzy-ds build. -->';
export function renderSpecIndex(specs: Spec[], specsDir: string): string;
export const specIndexGenerator: Generator;   // name 'spec-index', checkedElsewhere: true (its staleness is a spec-stage finding here), roles left at the default ['home']
```

- Rows: components first, then patterns, each sorted by name. Platforms appear in `web, ios, android` order. Tokens are the sorted union of every platform's allowlist (§6.4), or `—` when empty. Cell text goes through `markdownInline`. The file ends with exactly one newline.
- Generator: no role guard. `roles` stays at Plan 0's default `['home']`, so `build` never runs it in a consumer. It runs `loadSpecs(root, layout.specs)` and renders only the valid specs (`check` reports problems; `build` never fails on them). Return `[{ path: 'specs/index.md', contents }]`.
- Registration: `src/build/generators.ts` imports `specIndexGenerator` from `src/spec/index-md.ts` and adds it to the `generators` array literal.

- [ ] **Step 1: Write the failing tests**

- `renders the exact index`. Parse the Task 1 fixtures, override FormRow's `status` to `draft` and `tokens` to `{ web: ['space.inline.md'] }` on the parsed `Spec`, and expect exactly:

```
<!-- Generated by izzy-ds from specs/. Do not edit; run izzy-ds build. -->
# Specs

| Name | Kind | Status | Platforms | Tokens | Path |
|---|---|---|---|---|---|
| Button | component | stable | web, ios, android | color.action.primary, color.text.on-action, radius.control, space.inline.md | [components/button.md](components/button.md) |
| FormRow | pattern | draft | web | space.inline.md | [patterns/form-row.md](patterns/form-row.md) |
```

- `no specs renders the header and the table head only`.
- `specIndexGenerator.roles is undefined` (so `build` runs it only in a home).
- `generator skips a malformed spec`.
- `generators contains an entry named 'spec-index'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/spec/index-md.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `renderSpecIndex` and `specIndexGenerator`, and add it to the `generators` array literal in `src/build/generators.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/spec/index-md.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/spec/index-md.ts src/build/generators.ts test/spec/index-md.test.ts
git commit -m "feat(spec): generate specs/index.md"
```

### Task 4: Test doubles, command IO, rendered unit ids and adapter preparation

**Files:**
- Create: `src/check/units.ts`, `src/check/prepare.ts`, `src/cli/command-io.ts`, `test/support/stub-adapter.ts`, `test/support/fixtures.ts`, `test/support/repo.ts`
- Test: `test/check/units.test.ts`, `test/check/prepare.test.ts`

**Interfaces:**
- Consumes: `SPEC_NAME` (Task 1 `src/spec/parse.ts`); commander's `CommanderError`; Plan 0 `Adapter` (including `hosts`), `AdapterContext`, `CheckScope` (`src/core/seams.ts`), `CoreCheckContext`, `Registry`, `RenderConfig`, `CheckUnitResult`, `Config`, `parseConfig`, `defineAdapter`, `platformNames`, `DtcgType`.
- Produces:

```ts
// src/check/units.ts — the rendered unit id grammar Plans 4–6 are asked to emit; the one parser for it
export function renderedUnitId(platform: Platform, component: string, state: string, config: RenderConfig, check?: string): string;   // appends '#<check>' when given
export interface ParsedRenderedUnit {
  platform: Platform; component: string; state: string;   // component and state decoded
  configKey: string;              // the raw (still encoded) text after '@', up to '#'
  config: RenderConfig | null;    // decoded when configKey is the five-part form; otherwise null
  check?: string;                 // decoded text after '#'
}
export function parseRenderedUnitId(unit: string): ParsedRenderedUnit | null;

// src/check/prepare.ts
export const PLATFORM_ORDER: readonly Platform[];                 // ['web', 'ios', 'android']
export function builtPlatforms(config: Config): Platform[];       // keys of config.platforms, in PLATFORM_ORDER
export function selectedPlatforms(config: Config, platforms?: readonly Platform[]): Platform[];   // built ∩ platforms in PLATFORM_ORDER; omitted = every built platform, [] = none
export interface CheckSelection { platforms: Platform[]; host: NodeJS.Platform }
export interface SelectedCoreCheckContext extends CoreCheckContext { selection: CheckSelection }   // what runCheck passes every core check
export function selectionOf(ctx: CoreCheckContext): CheckSelection;   // ctx.selection when present, else every built platform and process.platform
export interface PreparedAdapter { platform: Platform; adapter: Adapter; ctx: AdapterContext<unknown>; onHost: boolean }   // onHost: hosts omitted or includes the host
export function prepareAdapters(input: {
  root: string; config: Config; registry: Registry | null; specs: Spec[];
  tier: Tier; scope: CheckScope; adapters: readonly Adapter[];
  platforms?: readonly Platform[];   // RunCheckOptions.platforms; an unselected platform is skipped before its options are parsed
  host?: NodeJS.Platform;            // default process.platform
}): { ready: PreparedAdapter[]; errors: CheckUnitResult[] };
export function offHostUnit(p: PreparedAdapter, unit: string, stage: Stage): CheckUnitResult;   // not-run, requires 'ci-environment', detail 'runs on <hosts joined by ", ">'

// src/cli/command-io.ts — shared by `check` (Task 12), `attest` (Task 13) and Plan 3's commands
export interface CommandIO { root: string; findRoot?: () => Promise<string>; out(s: string): void; err(s: string): void; env: NodeJS.ProcessEnv; today(): string }   // today: UTC YYYY-MM-DD
export function processIO(rootOption?: string): CommandIO;   // cwd, findRoot (project-root.ts), stdout, stderr, process.env
// src/cli/project-root.ts (W1 guide final check: a command run from app/src found no config)
export function projectRoot(cwd: string, rootOption: string | undefined): Promise<string>;
  // The project root every command works in. The program's global `--root <dir>` (accepted before or after the
  // command: `izzy-ds --root x check`, `izzy-ds build --root x`) names it, resolved against cwd, with no walk.
  // Otherwise: the nearest folder at or above realpath(cwd) that holds .izzy-ds/config.json, never above the top of
  // the git work tree cwd is in (`workTreeTop`, src/check/git.ts: `git rev-parse --show-toplevel`; a git failure where
  // a `.git` exists is a GitError), and outside git up to the filesystem root. A nested config closer to cwd wins: that
  // is intended, a nested project is its own project from inside it. The current folder, each folder above it and the
  // top are compared as real paths (fs.promises.realpath, native: a case-folding file system answers with the folder's
  // own case; PR #15 Codex review, P2: a GIT_WORK_TREE spelled in another case never matched, and the walk went on to a
  // parent project's config). A top that can't be resolved, or that isn't at or above the current folder, is a
  // GitError: the walk never goes on without its boundary. None found: ConfigError('(file)', '.izzy-ds/config.json
  // not found (searched <each folder, cwd first>); izzy-ds init isn't built yet: set the project up by hand (<guide URL>)').
  // A command finds its root only after its flags are valid; every stored path stays relative to the root found.
  // Tests (project-root.test.ts, exit-code.test.ts with the built CLI): from app/src the root config is found and `build`
  // writes at the root; --root overrides the walk, before or after the command; a config above the git top is ignored and
  // the error names the folders searched; a nested config wins; outside git the walk goes to the filesystem root.
export function exitCodeTwo(err: CommanderError): never;   // the .exitOverride callback: process.exit(err.exitCode === 0 ? 0 : 2), so usage errors exit 2 and --help exits 0

// test/support (test-only; every value in them is a labelled test input)
export function makeRepo(files: Record<string, string>): Promise<string>;   // temp dir under os.tmpdir()
export function writeRepoFile(root: string, rel: string, text: string): Promise<void>;
export function removeRepo(root: string): Promise<void>;
export function fakeIO(root: string, env?: NodeJS.ProcessEnv): CommandIO & { stdout: string[]; stderr: string[] };   // today() = '2026-10-26'
export interface StubInit {
  run?: (stage: 'source' | 'rendered', scope: CheckScope) => CheckUnitResult[] | Error;
  tokenUsage?: Record<string, string[]> | Error;
  dependencies?: Record<string, string[]> | null | Error;
  toolVersions?: Record<string, string | null> | Error;
  hosts?: NodeJS.Platform[];
}
export interface StubAdapter extends Adapter { calls: { method: string; stage?: string; scope?: CheckScope; files?: string[] }[] }   // one entry per method call
export function stubAdapter(platform: Platform, init?: StubInit): StubAdapter;   // optionsSchema and outputOptionsSchema: z.strictObject({})
export function testConfig(over?: Record<string, unknown>): Config;   // role 'both', prefix 'izzy', sourceLocale 'en', locales ['en','fr'], core strict
export function testRegistry(names: string[], aliases?: Record<string, string[]>): Registry;   // tier 'semantic'; type 'color' for color.*, 'dimension' for every other name; names from platformNames(name, type, 'izzy')
export function testSpec(over: Partial<Spec> & { name: string }): Spec;
```

- Stub defaults. A given `tokenUsage` or `dependencies` record is returned restricted to the requested files, a given `null` is returned as is, and a given `Error` is thrown. When a field is omitted:
  - `tokenUsage` returns `{}`, so no file uses any token.
  - `dependencies` returns `{}`, so every file resolves with no imports.
  - `toolVersions` returns `{}`.
  - `run` returns `[]`.
- Grammar: `<platform>:rendered:<component>/<state>@<brand>,<appearance>,<direction>,<textSize>,<locale>[#<check>]`, with every part `encodeURIComponent`-encoded.
- `parseRenderedUnitId` is the only parser. It matches `^(web|ios|android):rendered:([^/@#]+)/([^@#]+)@([^#]+)(?:#(.+))?$`, so it accepts any text after `@`. A non-five-part config text such as `ios:rendered:Button/disabled@dark-rtl-largest` (test input) parses with `configKey: 'dark-rtl-largest'` and `config: null`. Caching, state coverage and coverage counts use `component`, `state` and `configKey`. `config` is non-null only when `configKey` splits on `,` into exactly five parts whose decoded `direction` is `ltr|rtl` and `textSize` is `default|largest`.
- It returns `null` when the decoded component doesn't match `SPEC_NAME` or a part fails to decode. Route units such as `web:rendered:route:/services@…` are therefore not component units.

- [ ] **Step 1: Write the failing tests**

- `renderedUnitId('web','Button','disabled',{ brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'en' })` returns `'web:rendered:Button/disabled@izzy,dark,rtl,largest,en'`, and with `check 'snapshot'` returns the same id + `'#snapshot'`. `parseRenderedUnitId` round-trips both forms: `configKey` `'izzy,dark,rtl,largest,en'`, `config` deep-equal to the input, and `check` `'snapshot'` or undefined.
- `parts containing , / @ # are encoded and round-trip`. Test inputs: appearance `high-contrast`, locale `ar-XB`, brand `a,b/c@d#e`.
- `a non-five-part config text parses with config null`: the test input `ios:rendered:Button/disabled@dark-rtl-largest` → `{ platform: 'ios', component: 'Button', state: 'disabled', configKey: 'dark-rtl-largest', config: null }`, with `check` undefined.
- `'web:source:src/a.css', 'web:rendered:route:/services@x' and 'web:rendered:Button/disabled' (no '@') parse to null`.
- `prepareAdapters`:
  - `ready only for platforms in config.platforms that have an adapter`.
  - `ios configured without an adapter → error unit 'ios:adapter'`.
  - `registry null → error '<p>:registry' whose detail contains 'izzy-ds build' for role both and 'izzy-ds sync' for consumer`.
  - `options {"x":1} against the stub's strict schema → error 'web:options' whose detail names 'x'`.
  - `ctx carries the parsed options, specs, tier and scope`.
  - `platforms ['ios'] on a web+ios config → only ios is ready, and invalid web options give no 'web:options' error`. `platforms [] → { ready: [], errors: [] }`.
  - `host 'linux' with an ios stub whose hosts is ['darwin'] → ios ready with onHost false; host 'darwin' → onHost true; a stub without hosts is onHost on any host`.
- `offHostUnit(ios, 'ios:source', 'source')` deep-equals `{ unit: 'ios:source', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail: 'runs on darwin', requires: 'ci-environment' }`.
- `selectedPlatforms(config, ['ios','web'])` on a web+ios+android config returns `['web','ios']`; omitted returns all three; `[]` returns `[]`. `selectionOf` returns `ctx.selection` when present, else every built platform with `process.platform`.
- `stubAdapter('web') with no init: tokenUsage → {}, dependencies → {}, toolVersions → {}, run → []`. `testRegistry(['color.action.primary', 'space.inline.md'])` gives the types `color` and `dimension`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/units.test.ts test/check/prepare.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `units.ts`, `prepare.ts`, `command-io.ts` and the test support files**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/units.ts src/check/prepare.ts src/cli/command-io.ts test/support test/check/units.test.ts test/check/prepare.test.ts
git commit -m "feat(check): rendered unit ids, adapter preparation, command IO and test doubles"
```

### Task 5: Dependency graph and input digests

**Files:**
- Create: `src/check/files.ts`, `src/check/digest.ts`, `src/check/graph.ts`
- Test: `test/check/files.test.ts`, `test/check/graph.test.ts`

**Interfaces:**
- Consumes: `PreparedAdapter`, `builtPlatforms` (Task 4); Plan 0 `homeLayout`, `HOME_DIR` (`src/core/layout.ts`), the `PlatformConfig` globs, `expandRepoGlobs` (`src/core/glob.ts`), `resolveInside`, `toRepoPath`, `sha256`, `REGISTRY_PATH`, `CONFIG_PATH`.
- Produces:

```ts
// src/check/files.ts
export const COMPONENT_PLACEHOLDER = '<component>';
export function expandGlobs(root: string, globs: string[], exclude?: string[]): Promise<string[]>;
export function matchesAny(file: string, globs: string[]): boolean;
export function galleryGlobs(globs: string[], component: string | null): string[];
export function filesInDir(root: string, dir: string, names: string[]): Promise<string[]>;   // one non-recursive listing of a repo dir
export const fold: (s: string) => string;   // s.normalize('NFC').toLowerCase().toUpperCase().toLowerCase(): Plan 3's full case folding
export function checkPackageDir(root: string, packageDir: string): Promise<void>;   // ConfigError at packageDir when its real path isn't its spelling (PR #10 C5)
// src/check/digest.ts
export function canonicalJson(value: unknown): string;     // compact JSON (no whitespace), object keys sorted at every depth
export type Digester = (file: string) => Promise<string>;  // sha256 of the file's raw bytes (read with Plan 0's readBytesSafe, never decoded text), or 'missing'
export function createDigester(root: string): Digester;    // memoised per path
// src/check/graph.ts
export interface ComponentInputs { spec: string; implementation: string[]; galleries: string[] }   // implementation and galleries each include their import closure
export interface GraphComponent { name: string; platforms: Platform[]; inputs: Partial<Record<Platform, ComponentInputs>>; builtFrom: string[]; usedBy: string[] }
export interface GlobalInput { file: string; platforms: Platform[] }
export interface DependencyGraph {
  config: Config;
  platforms: Platform[];                                // built here
  globals: GlobalInput[];
  sourceFiles: Partial<Record<Platform, string[]>>;
  sourceClosures: Partial<Record<Platform, Record<string, string[]>>>;   // each source file's import closure, resolved platforms only
  speclessGalleries: Partial<Record<Platform, Record<string, string[]>>>;   // each gallery file no spec on p owns (a screen) → its import closure ([] on an unresolved p)
  unresolved: Platform[];                               // dependencies() null, threw or unusable, no ready adapter, or adapter off-host
  components: Record<string, GraphComponent>;
  errors: CheckUnitResult[];
}
export function getGraph(input: { root: string; config: Config; specs: Spec[]; prepared: PreparedAdapter[] }): Promise<DependencyGraph>;
export function affectedComponents(g: DependencyGraph, changed: string[]): Partial<Record<Platform, string[]>>;
export function reachableInputs(g: DependencyGraph, platform: Platform, component: string): string[];
export function globalInputPlatforms(g: DependencyGraph, files: string[]): Platform[];   // the built platforms on which one of `files` is a global input
export const CLOSURE_PLATFORMS: readonly Platform[];   // ['web'] in v1: the platforms whose adapters resolve import closures
export interface DigestExtras { tier: Tier; tools: Record<string, string | null>; compat: string; host?: { platform: string; arch: string } }   // tools = the adapter's toolVersions result; host: the rendered stage only (Task 11)
export function componentDigest(g: DependencyGraph, d: Digester, platform: Platform, component: string, x: DigestExtras): Promise<string>;   // rejects for an unresolved or unbuilt platform
export function platformDigest(g: DependencyGraph, d: Digester, platform: Platform, x: DigestExtras): Promise<string>;                        // rejects likewise
```

Graph rules (§7.1):
- **`expandGlobs(root, globs, exclude)`** is Plan 0's `expandRepoGlobs(root, globs, exclude)`. It walks the repo itself, one directory at a time with `fs.promises.readdir`, starting each glob at its literal leading segments (`src/components/**/*.tsx` from `src/components`). It matches the files it finds against the config globs with `path.posix.matchesGlob`.
  - Config patterns never reach `fs.promises.glob`, and nothing outside the root, or behind a symlinked directory, is traversed. A symlinked folder inside the repo isn't followed either: a file reached only through it is not returned, though its real path is.
  - `resolveInside` runs once per start directory, not per file.
  - Excludes win over includes. An exclude of the form `<literal>/**` (`generated: ['tokens-dist/**']`) removes that whole directory, dot entries included. It always leaves out `node_modules` and the root's `.git`, keeps regular files only, drops anything `resolveInside` refuses, and returns sorted repo-relative POSIX paths.
- **`matchesAny`** uses `path.posix.matchesGlob`.
- **`filesInDir(root, dir, names)`** lists the one repo directory `dir` (`.` for the root) and never recurses. It uses `resolveInside`, then `fs.promises.readdir` with `withFileTypes`. It returns the regular files whose names match one of `names` (`matchesAny`), as sorted repo paths. A symlink is never returned. A `dir` that is missing, refused, or reached through a symlinked directory gives `[]`, as a walk would.
- **`checkPackageDir(root, packageDir)`** (PR #10 C5, matching Plan 3's packageDir ruling). Every web build input is spelled from `packageDir`, and git spells changed paths as stored, so a `packageDir` whose real path isn't its spelling would silently drop them. `runCheck` calls it right after `loadConfig` (Task 10), and it throws `ConfigError('packageDir', …)` (the CLI prints `config error at packageDir: …` and exits 2):
  - A spelling alias, which a case- or normalisation-insensitive file system (APFS) resolves: `fold(real) === fold(spelled)` and no segment is a symlink. `"Apps/Web" is spelled "apps/web" on disk; use that`. When only the Unicode normalisation differs, both spellings are shown with `\uXXXX` escapes, since they look the same.
  - A symlink, found by an `lstat` of each spelled segment: `"site" is a symlink to "packages/site"; use that`, or `"apps/web" goes through the symlink "apps" to "packages/web"; use that`.
  - A path leading outside the repo, or through a symlink that can't be resolved: `resolveInside`'s message.
  - `.`, and a `packageDir` that doesn't exist yet but whose existing part is spelled as on disk, pass.
- **`galleryGlobs(globs, null)`** returns the globs without the placeholder (shared gallery files). `galleryGlobs(globs, name)` returns the globs that have it, with the placeholder replaced by `name`.
- **Globals and the platforms they touch.** One set of rules gives both the globs `getGraph` walks and a classifier for any path, so a file in a digest also selects its components when it changes, and a deleted file classifies like an existing one.
  - Every file under `layout.tokens`, `REGISTRY_PATH` under `layout.registryRoot`, `CONFIG_PATH` and `layout.foundations/**` touch every built platform. The registry and config paths are listed even when absent (their digest is then `missing`). In a consumer, so does everything else under `HOME_DIR` except `<layout.specs>/components/**` and `<layout.specs>/patterns/**`, which are spec files and follow the spec rule below.
  - **Kit files:** `.izzy-ds/<p>/**` touches `p`, for each built `p`. The build output under the kit dirs is excluded as pruned `<literal>/**` excludes, so the walk never enters it: `.izzy-ds/ios/tools/.build/**`, `.izzy-ds/ios/IzzyDSTestKit/.build/**` (SwiftPM), `.izzy-ds/android/build/**` and `.izzy-ds/android/.gradle/**` (Gradle, for the included kit build). `.izzy-ds/cache/`, `.izzy-ds/baseline.json` and `.izzy-ds/reviews/` touch nothing: the cache can't invalidate itself.
  - **Web build inputs:** directly in the repo root and in `config.packageDir` (one directory when it is `.`), these files touch `web`, when web is built:
    - the lockfiles `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`;
    - `package.json` (browserslist, and its `postcss` and `babel` keys);
    - the build configs matching `next.config.*`, `tailwind.config.*`, `postcss.config.*`, `vite.config.*`, `vitest.config.*`, `astro.config.*`, `svelte.config.*`, `nuxt.config.*` and `vue.config.*`;
    - the files matching `tsconfig*.json`, `babel.config.*`, `.babelrc`, `.babelrc.json`, `.postcssrc*` and `.browserslistrc`;
    - the build-time environment `.env*`. Only a hash of its content enters a digest; the content is never stored.

    The listed build configs (the first list above) also go to web's `dependencies()` (below), and their import closure (a Tailwind preset, a PostCSS plugin file, the `locales.mjs` an `astro.config.mjs` imports) touches `web` too. A dependency or build-config bump therefore invalidates every web result: correctness wins over cache hits. The root is included because a workspace keeps its lockfile and base tsconfig there. Only those two directories count: a nested `src/tsconfig.json` does not. They're found with one `filesInDir` listing per directory, never with `expandGlobs`. A glob such as `next.config.*` has a wildcard in its first segment, so `expandRepoGlobs` would start it at the root and walk the whole tree, including a Next.js `.next/` cache, on every graph build. The classifier still matches the same names as globs (`posix.join(dir, name)`), so a deleted lockfile classifies too.
  - **`<packageDir>/public/**`** touches `web`: fonts and images reached through `url()`, `next/font/local` and Storybook `staticDirs`. It's walked with `expandGlobs` from `<packageDir>/public` (`public/**` when `packageDir` is `.`), never from the root.
  - The iOS and Android equivalents are recorded here and not yet graph rules: `Package.resolved` (the app's and the test kit's) for iOS, and the Gradle files (`settings.gradle(.kts)`, `build.gradle(.kts)`, `gradle.properties`) plus `gradle/libs.versions.toml` for Android. Both platforms are unresolved until their adapters resolve closures, so their cache is never read. The rules land when a Swift or Kotlin `dependencies()` does.
  - `config.globalStyles` matches touch the platforms whose `source` globs match the file, or all platforms when none match.
  - Each platform's `translations` matches and shared gallery files touch only that platform. The shared gallery globs include the gallery's own infrastructure:
    - the Storybook config dir (Plan 3's proposal and Plan 4 Task 15 step 6);
    - the Astro states route and the React/Vite states entry (Plan 4);
    - the goldens, as shared globs on both native platforms, never per component: iOS `<snapshots>/**` (Plan 5) and Android `…/src/test/screenshots/**` (Plan 6).

    Being shared makes them globals, which Task 13's attestation context doesn't read, so re-recording snapshots never makes a review stale. Per-component globs would put the images in a component's `galleries`, which it does read. Shared gallery files are walked once, in each platform's gallery walk, and never again with the other configured globals. The **import closure of the shared gallery files** (from `dependencies()`, below) touches that platform too. Those files come from the adapter, so they classify by list membership, not by glob.
  - Dot segments: Plan 0's matcher never lets `*` or `**` match a dot segment the glob doesn't name. So `tokens/**` leaves out `tokens/.x`, and a consumer's `.izzy-ds/home/**` leaves out the impeccable sidecar `.izzy-ds/home/.impeccable/design.json`, which is agent-facing data, not a render input, and isn't a global in a home either. A glob that names the dot segment (`.storybook/**`) matches it.
- **`sourceFiles[p]`** is `expandGlobs(source, generated)`.
- **`sourceClosures[p]`** maps each source file with imports to its import closure (sorted, unique), on a resolved `p`. The platform-wide rendered work (routes, pages) renders the source files, so their closure (a page's `src/data/home.json`) is an input of `platformDigest`, and Task 11 routes a changed closure file to the source files that import it.
- **`speclessGalleries[p]`** (PR #10 C3) maps every gallery file the per-component gallery globs find that no spec listing `p` owns (a screen, such as `stories/Screen.stories.tsx` with no Screen spec) to its import closure (sorted, unique; `[]` with no imports or on an unresolved `p`). A screen is platform-wide work, so it and its closure are inputs of `platformDigest`: a new or changed screen, or a changed file it imports, misses `@platform`, and Task 11 routes a changed closure file to the screens that import it.
- **Component inputs.** For each spec and each listed platform `p` built here:
  - `spec` is the spec file.
  - `implementation` is `[impl, ...closure(impl)]`, unique and sorted. An `impl` that isn't a repo path is dropped (never requested, never read).
  - `galleries` is the gallery files of `name` plus their import closure, unique and sorted. The gallery globs are expanded once per `getGraph` call, not once per component: one `expandGlobs([...galleryGlobs(cfg.galleries, '*'), ...galleryGlobs(cfg.galleries, null)])` per platform, with the placeholder as `*`. Each component then keeps the files for which `matchesAny(file, galleryGlobs(cfg.galleries, name))` holds. The shared files are those matching `galleryGlobs(cfg.galleries, null)`. One walk serves every component, which keeps a repo with many components fast (Plan 0's `expandRepoGlobs` walks from each glob's literal start, so per-component calls would each walk again). A gallery's closure lives in `galleries`, never in `implementation`, so Task 7's allowlist attribution (`ownedFiles`) never counts tokens a story or fixture uses.
- **Closures.** One `dependencies(ctx, files)` call per ready, on-host platform in `prepared`. `files` is sorted and unique: the implementation files of the specs listing `p`, every gallery file the per-component gallery globs find (spec'd or not), `p`'s shared gallery files, `sourceFiles[p]`, and for web the listed build configs (`next.config.*`, `tailwind.config.*`, `postcss.config.*`, `vite.config.*`, `vitest.config.*`, `astro.config.*`, `svelte.config.*`, `nuxt.config.*`, `vue.config.*`).
  - A component gallery file's closure joins that component's `galleries`. The closure of a shared gallery file or a web build config becomes global inputs touching `p`.
  - Plans 4–6 adapters return a key for every requested file, and map a file that isn't script, style or markup (an image, a font, `.storybook/preview-head.html`) to `[]`, never `null` or a throw. The graph now passes whole gallery directories, and one such file mustn't make the platform unresolved.
  - A file with no key in the result has no imports (the adapter contract; Plans 4–6 adapters return a key for every file they're asked about).
  - It returns `null`, the platform has no ready adapter (unselected, or `prepareAdapters` failed), or the adapter is off-host (never called) → the platform is `unresolved`, `implementation` is `[impl]` and `galleries` is the gallery files alone.
  - **An unusable result** also makes the platform `unresolved`, with no error unit. That covers anything but a plain object (a `Map`, an array, a string, `undefined`), or a requested key whose value isn't an array of strings (a `Set`, a string, `null`, `[42]`). It also covers a requested key whose closure has an entry that isn't a repo path (`isRepoPath` false: absolute, `C:/…`, a `.` or `..` segment such as `src/./a.ts`, or a `\`). Such entries are never read. Reading the result as "no imports" would let a cached result outlive a change the closure should have listed. Keys nobody requested are ignored.
  - It throws → error unit `<p>:dependencies` (stage `spec`, detail is the message), and the platform is `unresolved`.
- **`usedBy`** is the reverse of `builtFrom`, ignoring names with no spec.
- **`affectedComponents`:**
  - A global (by the global rules' globs, or by membership in `g.globals` for a shared gallery's closure) → every component on the platforms it touches.
  - A spec file → that component on every platform it lists that is built here.
  - A file in `inputs[p].implementation` or `inputs[p].galleries` (closures included) → that component on `p`. A path matching the component's own gallery glob (`galleryGlobs(cfg.galleries, name)`) → that component on `p` too, so a deleted gallery file classifies.
  - A file matching `p`'s `source` globs while `p` is unresolved → every component on `p`.
  - Then add `usedBy` ancestors on the same platform, using a visited set.
  - Matching is by glob and by list membership, so deleted files classify too. Each list is sorted.
- **`reachableInputs(p, S)`** is the globals touching `p` plus the spec, implementation and gallery files of `S` and of every transitive `builtFrom` child listing `p`, using a visited set. Sorted and unique.
- **`componentDigest`** is `sha256(canonicalJson({ v: 1, inputs: [[file, await d(file)], …], tier, tools, compat, host }))` over `reachableInputs`. `host` is absent except in the rendered stage, and `canonicalJson` drops it then, so other digests are unchanged by it.
- **`platformDigest`** is the same over every global touching `p`, `sourceFiles[p]` and their import closure (`sourceClosures[p]`), the spec-less gallery files and their import closure (`speclessGalleries[p]`), and every component's inputs on `p`. So every gallery file, with or without a spec, is in it.
- **`globalInputPlatforms(g, files)`** uses the classifier `affectedComponents` uses for globals (the glob rules, so a deleted path classifies, plus membership in `g.globals`).
- **`CLOSURE_PLATFORMS`** is `['web']` in v1: the platforms whose adapters resolve import closures. On these, `unresolved` means this run lost the closure. Task 10 then keeps `<p>:spec` out of `complete`. On the others (ios and android in v1), `unresolved` is the normal state, and pruning proceeds. Plans 5 and 6 add their platform when their adapter's `dependencies()` gains closures.
- Both **reject** for a platform in `unresolved` (`<p> is unresolved: …`) or not built here (`<p> is not built here`). An unresolved platform's inputs are unknown, so no digest can cover them, and its cache is never read or written (Task 11).
- **`getGraph`** is memoised in a `WeakMap` keyed by the `Config` object, because `runCheck` and the core checks share one `Config` per run. Within a `Config`, entries are keyed by the sorted on-host platforms of `prepared`, so a `--platform` run's narrowed graph and the attestation check's full graph (Task 14) never share an entry. `runCheck` loads a fresh `Config` each run. Tests that change files between runs pass a fresh `Config` too.

- [ ] **Step 1: Write the failing tests**

`files.test.ts`:
- `expandGlobs returns sorted POSIX file paths and never directories`.
- `always excludes node_modules and .git`.
- `skips a symlink that resolves outside the root` (Review Focus 2).
- `matchesAny('src/components/Button.tsx', ['src/**/*.tsx'])` is true.
- `galleryGlobs(['src/<component>.stories.tsx', 'Gallery/Root.swift'], 'Button')` returns `['src/Button.stories.tsx']`, and with `null` it returns `['Gallery/Root.swift']`.
- `createDigester returns 'missing' for an absent file, equal digests for equal bytes, and reads each path once`. It reads through `readBytesSafe`, so a file with non-UTF-8 bytes digests as `sha256(bytes)` (not of a decoded string), and a symlink or escaping path is refused, not hashed.
- `canonicalJson({ b: 1, a: { d: 1, c: 2 } })` returns `'{"a":{"c":2,"d":1},"b":1}'`.

`graph.test.ts` setup:
- A temp repo with web and ios built.
- The web stub's `dependencies` is `{ 'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/styles/button.css'], 'src/components/Button.stories.tsx': [<Button's closure>, 'src/stories/fixtures.ts'], 'src/gallery/index.ts': ['src/gallery/theme.tsx'], '.storybook/preview.tsx': ['src/gallery/theme.tsx'] }`. The ios stub's is `null`.
- Specs: Icon, Button (`builtFrom: ['Icon']`) and Card list web and ios. FormRow (a pattern with `builtFrom: ['Button']`) lists web only.
- `galleries: ['src/components/<component>.stories.tsx', 'src/gallery/index.ts', '.storybook/**']`, `translations: ['src/locales/*.json']`.
- The repo also has `.izzy-ds/web/playwright.config.mjs`, `.izzy-ds/ios/swiftlint.yml`, `.izzy-ds/cache/web/last.json`, `package-lock.json`, `next.config.mjs` and `tsconfig.json`.
- All test inputs.

`graph.test.ts` cases:
- `tokens/color.tokens.json → { web: ['Button','Card','FormRow','Icon'], ios: ['Button','Card','Icon'] }`.
- `src/locales/fr.json → every web component, no ios`.
- `a globalStyles file matching web source globs → web only`.
- `src/components/Icon.tsx → web: ['Button','FormRow','Icon']` (transitive `usedBy`).
- `specs/components/button.md → { web: ['Button','FormRow'], ios: ['Button'] }` (FormRow doesn't list ios).
- `src/components/Button.stories.tsx → web: ['Button','FormRow']`. `src/gallery/index.ts → every web component`.
- `any ios source file → every ios component; unresolved contains 'ios'`.
- `consumer layout: .izzy-ds/home/specs/components/button.md → { web: ['Button','FormRow'], ios: ['Button'] }, while .izzy-ds/home/tokens/color.tokens.json and .izzy-ds/home/specs/foundations/color.md → every component on both platforms`.
- `src/styles/button.css (in Button's closure) → Button and FormRow`.
- `README.md → {}`.
- `a deleted file that matches ios source globs still affects ios`.
- `built-from cycle A → B → A: affectedComponents and reachableInputs terminate and include both` (Review Focus 4).
- `dependencies() throwing → one error unit 'web:dependencies' and 'web' in unresolved`.
- `reachableInputs('web','Button') contains Button's spec, Button.tsx, Icon.tsx, button.css, Button.stories.tsx, Icon's spec, src/locales/en.json and tokens-dist/registry.json`.
- `componentDigest changes when a reachable file, the tier, a tool version or the compat digest changes, and when a closure file is deleted` (Review Focus 3).
- `componentDigest stays the same when Card.tsx changes`.
- `getGraph called twice with the same Config calls dependencies() once`.
- `getGraph with only the ios adapter prepared never calls web's dependencies() and lists web in unresolved; a later call on the same Config with both prepared builds its own graph and resolves web`.
- `an off-host adapter's dependencies() is never called, and its platform is unresolved`.
- `dependencies() is called once per platform with the implementation files, the component gallery files and the shared gallery files`; Button's web `galleries` is its stories file plus that file's closure.
- `src/stories/fixtures.ts (a component gallery's closure) → web: ['Button','FormRow']`; `src/gallery/theme.tsx (a shared gallery file's closure) → every web component`; `.storybook/preview.tsx` and a not-yet-existing `.storybook/main.ts` → every web component.
- `kit files: .izzy-ds/web/** → web, .izzy-ds/ios/** → ios, .izzy-ds/android/** → android (when built), .izzy-ds/android/build/** → nothing; .izzy-ds/cache/**, .izzy-ds/baseline.json → nothing`.
- `web lockfiles and build configs (package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock, bun.lockb, next.config.*, tailwind.config.*, postcss.config.*, tsconfig*.json, babel.config.*) at the root and in packageDir → every web component; package.json and src/components/tsconfig.json → {}`.
- `consumer layout: .izzy-ds/home/.impeccable/design.json is not a global input and affects nothing` (dot segment).
- `a root .next/ with many files and a node_modules/ are never listed (fs.promises.readdir is recorded): the graph build makes as many listings as in the same repo without them`.
- `with packageDir 'site', site/ is listed exactly once and nothing below it; the inputs are found at the root and in site/; a symlinked site/next.config.js, a directory named site/tsconfig.d.json and site/src/tsconfig.json are not inputs; a packageDir that is a symlinked directory isn't followed`.
- `a closure entry that isn't a repo path ('../outside/x.ts', '/etc/hosts', 'C:/x.ts', 'src/./a.ts', 'src\\b.ts'), under an implementation, component-gallery or shared-gallery key → the platform is unresolved and the entry is in no input list`.
- `a requested key whose value is a Set, a string, null, [42] or contains null → unresolved with no error unit; a key nobody requested is ignored`. `A result that is undefined, an array, a string or a Map → unresolved`.
- `componentDigest and platformDigest reject for an unresolved platform ('ios is unresolved') and for one not built here ('android is not built here')`.
- `every reachable input of a component, when changed, affects that component on that platform` (selection and digest agree, cycles included).
- `the gallery globs are walked once per platform per getGraph call, however many components there are`; the shared gallery globs (`src/gallery/index.ts`, `.storybook/**`) are in exactly one `expandRepoGlobs` call.
- `CLOSURE_PLATFORMS is ['web']`.
- `.babelrc, .babelrc.json, .postcssrc, .postcssrc.json, .postcssrc.mjs and package.json at the root or in packageDir → every web component; src/package.json → {}`.
- `tailwind.config.ts and next.config.mjs are passed to web's dependencies(); the preset in tailwind.config.ts's closure is a web global; a deleted postcss.config.mjs still classifies`.
- `<packageDir>/public/** → every web component (an existing, new or deleted file); with packageDir 'site', site/public/logo.svg is a web global and a root public/ file affects nothing`.
- `the kit walk lists no directory under .izzy-ds/ios/tools/.build, .izzy-ds/ios/IzzyDSTestKit/.build, .izzy-ds/android/.gradle or .izzy-ds/android/build (fs.promises.readdir is recorded), while .izzy-ds/ios/tools itself is walked`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/files.test.ts test/check/graph.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `files.ts`, `digest.ts` and `graph.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/files.ts src/check/digest.ts src/check/graph.ts test/check/files.test.ts test/check/graph.test.ts
git commit -m "feat(check): dependency graph, change expansion and input digests"
```

### Task 6: Spec integrity check

**Files:**
- Create: `src/spec/integrity.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/spec/integrity.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5, including `selectionOf` (Task 4); Plan 0 `CoreCheck`, `CoreCheckContext`, `homeLayout`, `adapters` (`src/adapters/index.ts`), `readTextSafe`, `resolveInside`.
- Produces:

```ts
export interface SpecCheckDeps { adapters: () => readonly Adapter[] }
export function createSpecIntegrityCheck(deps: SpecCheckDeps): CoreCheck;   // name 'spec-integrity', stage 'spec'
export const specIntegrityCheck: CoreCheck;                                // createSpecIntegrityCheck({ adapters: () => adapters }); the registered item
export function findCycles(specs: Spec[]): string[][];                     // each cycle rotated to start at its smallest name, deduplicated
```

- Registration: `src/check/core-checks.ts` imports `specIntegrityCheck` from `src/spec/integrity.ts` and adds it to the `coreChecks` array literal. `integrity.ts` reads `adapters` (Plan 0 `src/adapters/index.ts`) only inside the `() => adapters` closure.

Units and rules. Every finding has `stage: 'spec'`, and `file` is the spec file unless stated otherwise.

| Unit | Scope | Rule | `snippet` / `symbol` |
|---|---|---|---|
| `core:spec:<Name>` | core | `core/spec-token-unknown`: an allowlisted token missing from the registry (primitives are never there) | token / `tokens.<p>` |
| `core:spec:<Name>` | core | `core/spec-built-from-unknown` | child name / `built-from` |
| `core:spec:cycles` | core | `core/spec-built-from-cycle`. Message `A → B → A`; file is the spec file of the cycle's first name | message / `built-from` |
| `core:spec:index` | core | `core/spec-index-stale` (roles home and both only; missing counts as stale). `file` is `<layout.specs>/index.md` | — / — |
| `<p>:spec:<Name>` | `p` | `<p>/spec-implementation-missing`, only for selected `p` | path / `implementations.<p>` |
| `<p>:spec:coverage` | `p` | `<p>/component-without-spec`, only for selected `p`; `file` is the component file | — / — |

- **Selection:** `selectionOf(ctx)` gives the platforms and host. Per-platform units exist only for its platforms (Plan 0's "per-platform spec units"), and the check passes `platforms` and `host` to `prepareAdapters`, so an unselected platform's adapter is never called. Implementation paths and coverage need no adapter, so they run for an off-host platform too.
- **Registry `null`:** one `error` unit `core:spec:registry` ("registry not available"). Units that don't need the registry still run.
- **Coverage files:** `expandGlobs(cfg.components)` minus `generated` and minus gallery files (`galleryGlobs(cfg.galleries, '*')` plus the shared gallery globs). Each must equal some spec's `implementations[p]`.
- **Implementation existence:** checked with `resolveInside` and `stat`. A path that resolves outside the repo is missing, with the message "outside the repo" (Review Focus 2).
- **Index:** compare `readTextSafe(layout.specs + '/index.md')` with `renderSpecIndex(specs, layout.specs)`.

- [ ] **Step 1: Write the failing tests**

All tests run against a temp repo with the web stub adapter and `testRegistry(['color.action.primary', 'color.text.on-action', 'radius.control', 'space.inline.md'])`. The valid repo (test inputs), which each test changes as it states:
- Web only, with `components: ['src/components/*.tsx']`, `galleries: ['src/components/<component>.stories.tsx']` and `generated: ['src/generated/**']`.
- Specs: Button (`builtFrom: ['Icon']`, platforms `[web]`, `tokens.web` the four §6.2 tokens) and Icon (platforms `[web]`, `tokens.web: []`).
- Files `src/components/Button.tsx`, `src/components/Icon.tsx`, `src/components/Button.stories.tsx`, and `specs/index.md` equal to `renderSpecIndex` of the two specs.
- The web stub's `dependencies` is omitted (`{}`), and its `tokenUsage` returns exactly each file's allowlist: `Button.tsx` → the four tokens, `Icon.tsx` → `[]`. Task 6 never calls `tokenUsage`; this setting is what keeps the test green once Task 7 does.

- `a valid repo → every unit passes`. The units are exactly `core:spec:Button`, `core:spec:Icon`, `core:spec:cycles`, `core:spec:index`, `web:spec:Button`, `web:spec:Icon`, `web:spec:coverage`.
- `tokens.web: [color.amber.400] → core/spec-token-unknown with snippet 'color.amber.400' and symbol 'tokens.web'`.
- `registry null → error unit core:spec:registry, and web:spec:coverage still runs`.
- `missing src/components/Button.tsx → web/spec-implementation-missing on web:spec:Button`.
- `an ios implementation in a web-only repo → no ios unit`.
- `an implementation path that is a symlink resolving outside the repo → missing with 'outside the repo'` (Review Focus 2).
- `src/components/Card.tsx matching components globs with no spec → web/component-without-spec with file 'src/components/Card.tsx'`.
- `Button.stories.tsx and generated files are never coverage failures`.
- `built-from: [Spinner] with no Spinner spec → core/spec-built-from-unknown`.
- `cycle Button → Icon → Button → exactly one finding with message 'Button → Icon → Button'`. `A self-reference 'Icon → Icon' is found too` (Review Focus 4).
- `findCycles` returns `[['Button','Icon']]` for that cycle regardless of spec order.
- `stale or missing specs/index.md → core/spec-index-stale`. `role consumer → no core:spec:index unit`.
- `selection { platforms: ['ios'] } on a web+ios repo (ios stub added) → ios:spec:* units and no web:spec:* unit; the web stub records no call`. `selection { platforms: [] } → only core:spec:* units, and no stub records a call`.
- `coreChecks contains specIntegrityCheck, named 'spec-integrity'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/spec/integrity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `createSpecIntegrityCheck` and `findCycles`, and register the check**

The check calls `prepareAdapters` with the selection's `platforms` and `host` (ignoring its errors, which `runCheck` reports) and `getGraph`, so it shares `runCheck`'s graph entry. `findCycles` is a DFS with white/grey/black colouring.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/spec && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/spec/integrity.ts src/check/core-checks.ts test/spec/integrity.test.ts
git commit -m "feat(spec): spec integrity core check"
```

### Task 7: Per-platform token allowlist

**Files:**
- Create: `src/spec/allowlist.ts`
- Modify: `src/spec/integrity.ts`
- Test: `test/spec/allowlist.test.ts`

**Interfaces:**
- Consumes: `DependencyGraph` (Task 5), `createSpecIntegrityCheck` (Task 6), `offHostUnit` (Task 4), Plan 0 `indexRegistry`, `Adapter.tokenUsage`.
- Produces:

```ts
export function ownedFiles(g: DependencyGraph, platform: Platform, component: string): string[];
export interface AllowlistResult { notAllowed: { token: string; file: string }[]; stale: string[] }
export function checkAllowlist(allowlist: string[], owned: string[], usage: Record<string, string[]>, registry: Registry): AllowlistResult;
```

- **`ownedFiles(p, S)`:** `S`'s implementation set on `p`, minus the whole implementation set on `p` of every other spec `C` whose implementation file is in that set, except that `S`'s own implementation file is never subtracted. Tokens inside a `built-from` child count for the child (§6.4). On an unresolved platform it's just `[impl]`. Each subtraction is a single pass over the specs, so cycles terminate, and in a mutual import each spec still owns its own file.
- **Usage:** one `adapter.tokenUsage(ctx, files)` per ready, on-host platform (ready already means selected), where `files` is the union of every spec's owned files on that platform. A file absent from the result uses no tokens. Each returned name is canonicalised: `indexRegistry(registry).get(name)?.name`; else `name` itself when some `registry.tokens[i].name === name` (a dotted name); else left unchanged. So an alias or a platform name counts as its token. Names not in the registry are left to the adapter's source rules.
- **Findings on `<p>:spec:<Name>`:**
  - `<p>/spec-token-not-allowed`: `file` is the first sorted owned file that uses the token, `snippet` is the token, `symbol` is `Name`.
  - `<p>/spec-token-stale`: `file` is the spec, `snippet` is the token, `symbol` is `tokens.<p>`.
- **When `tokenUsage` throws:** error unit `<p>:spec:token-usage`, and that platform's allowlist checks are skipped. They are also skipped when the implementation is missing or the platform isn't ready.
- **Off-host adapter:** `tokenUsage` isn't called. The platform gets `offHostUnit(prepared, '<p>:spec:token-usage', 'spec')` instead, and its allowlist checks are skipped.

- [ ] **Step 1: Write the failing tests**

- `Button.tsx uses radius.control, which tokens.web lacks → web/spec-token-not-allowed with file 'src/components/Button.tsx' and snippet 'radius.control'`.
- `tokens.web lists space.inline.md and nothing uses it → web/spec-token-stale with file 'specs/components/button.md'`.
- `color.text.on-action used only in Icon.tsx (Button is built from Icon): required in Icon's list, stale in Button's`.
- `tokenUsage returning the alias '--izzy-legacy-gap' counts as its token`. The test registry gives `space.inline.md` that alias.
- `tokenUsage returning the dotted name 'radius.control' and the CSS variable '--izzy-radius-control' both count as radius.control`.
- `ios with dependencies null: only Button.swift is read for Button`.
- `a helper imported only by Button counts for Button`.
- `cycle Button ↔ Icon (each imports the other): ownedFiles(Button) is ['src/components/Button.tsx'] and ownedFiles(Icon) is ['src/components/Icon.tsx']` (Review Focus 4).
- `tokenUsage throwing → error unit 'web:spec:token-usage' and no allowlist findings for web`.
- `selection host 'linux' with an ios stub whose hosts is ['darwin'] → not-run 'ios:spec:token-usage' with requires 'ci-environment' and detail 'runs on darwin'; ios tokenUsage is never called; with Button.swift absent, ios:spec:Button still reports ios/spec-implementation-missing`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/spec/allowlist.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `ownedFiles` and `checkAllowlist`, and call them from the integrity check**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/spec && npx tsc --noEmit`
Expected: PASS, including Task 6's `a valid repo → every unit passes`, whose stub already reports each file's allowlist.

- [ ] **Step 5: Commit**

```bash
git add src/spec/allowlist.ts src/spec/integrity.ts test/spec/allowlist.test.ts
git commit -m "feat(spec): per-platform token allowlists with built-from attribution"
```

### Task 8: Baseline

**Files:**
- Create: `src/check/baseline.ts`
- Test: `test/check/baseline.test.ts`

**Interfaces:**
- Consumes: Plan 0 `Finding`, `CheckUnitResult`, `RenderConfig`, `Scope`, `Stage`, `sha256`, `readTextSafe`, `writeFileSafe`, `isRepoPath`; `makeRepo` (Task 4, tests only).
- Produces:

```ts
export const BASELINE_PATH = '.izzy-ds/baseline.json';
export const REASON = /^[^:\n]*[^:\s][^:\n]*:[ \t]*\S[^\n]*$/;  // '<who decided>: <why>', one line (no newline after the colon either)
export type FindingIdentity =
  | { kind: 'source'; rule: string; file: string; symbol: string; snippetHash: string; occurrence: number }
  | { kind: 'rendered'; rule: string; platform: Platform; component: string; state: string; config: RenderConfig; element: string };
export interface BaselineEntry {
  id: string;                     // 'sha256:<64 hex>' of the identity
  scope: Scope; stage: Stage;     // where it was found; decides when it may be pruned
  identity: FindingIdentity;
  message: string;                // for reviewers; not part of the identity
  reason: string;                 // matches REASON
  added: string;                  // YYYY-MM-DD
}
export interface Baseline { version: 1; entries: BaselineEntry[] }
export interface FingerprintedFinding extends Finding { id: string; identity: FindingIdentity; baselined: boolean }
export class BaselineError extends Error { constructor(field: string, message: string); readonly field: string }
export function normaliseSnippet(s: string): string;
export function fingerprintAll(findings: readonly Finding[]): Map<Finding, { id: string; identity: FindingIdentity }>;
export function splitSuppressions(results: CheckUnitResult[]): { results: CheckUnitResult[]; suppressed: Finding[] };   // keeps the same Finding objects
export function parseBaseline(json: string): Baseline;
export function loadBaseline(root: string): Promise<Baseline>;        // a missing file gives { version: 1, entries: [] }
export function serializeBaseline(b: Baseline): string;
export function withAccepted(b: Baseline, findings: readonly FingerprintedFinding[], reason: string, date: string): Baseline;
export function pruned(b: Baseline, seen: ReadonlySet<string>, ranSuccessfully: (e: BaselineEntry) => boolean): { baseline: Baseline; removed: BaselineEntry[] };
export function saveBaseline(root: string, b: Baseline): Promise<void>;   // writes serializeBaseline(b) only after parseBaseline accepts it
```

Identity (§7.5):
- **Which kind:** `render` set and `scope` is a platform → rendered, with `element ?? ''`. Anything else → source, with `file ?? ''`, `symbol ?? ''` and `snippetHash = sha256(normaliseSnippet(snippet ?? ''))`.
- **`normaliseSnippet`:** NFC, `\r\n` → `\n`, runs of whitespace collapsed to one space, then trimmed.
- **Occurrence:** group source findings by `(rule, file, symbol, snippetHash)`, order each group by `(line ?? 0, message)`, and number from 0.
- **`id`:** `sha256(JSON.stringify(tuple))`. The source tuple is `['source', rule, file, symbol, snippetHash, occurrence]`. The rendered tuple is `['rendered', rule, platform, component, state, brand, appearance, direction, textSize, locale, element]`.

Rules:
- **Suppressions:**
  - A finding whose `suppression.reason?.trim()` is non-empty moves to `suppressed`. A unit left with no findings becomes `pass`.
  - A suppression without a reason stays a failing finding. `splitSuppressions` returns the same `Finding` object, unchanged; `runCheck` adds the `suppressed without a reason: ` message prefix later, on the report's copy (Task 10), so fingerprint lookups by object still hit.
  - Adapters fill `suppression.reason` from the tool's own reason syntax where it has one (stylelint/ESLint ` -- <reason>`, impeccable `: <reason>`). Where it has none (Kotlin `@Suppress`, SwiftLint `swiftlint:disable`), the reason is a comment `// izzy-ds: <reason>` on the same line or the line directly above. This is the one standard across platforms.
- **`parseBaseline`:**
  - zod strict validation. Every `reason` matches `REASON`, `added` is `YYYY-MM-DD`, a source identity's `file` is `''` or passes `isRepoPath`, and ids are unique and equal to the recomputed id of their `identity` (this catches hand edits).
  - Errors throw `BaselineError` with the field path, e.g. `entries.3.reason`, by the same zod field rule as Task 1 (`unrecognized_keys` → `[...path, keys[0]]`, empty → `(root)`).
- **`serializeBaseline`:** entries sorted by `id`, then `JSON.stringify(b, null, 2) + '\n'`.
- **`withAccepted`:** a reason that fails `REASON` throws with field `reason`. Ids already present are skipped. Nothing is removed.
- **`pruned`:** removes the entries whose `id` is not in `seen` and for which `ranSuccessfully(entry)` is true. It never adds.

- [ ] **Step 1: Write the failing tests**

- `a source finding keeps its id when its line number changes`.
- `two identical violations in one selector get occurrences 0 and 1 and distinct ids, and shuffling the input changes neither`.
- `snippets differing only in whitespace or CRLF get the same id`.
- `a rendered id changes when any RenderConfig field or the element changes`.
- `parseBaseline rejects, naming the field: no reason, reason 'because', reason 'Jane:\nreason' and 'Jane: a\nb' (test inputs), duplicate ids, an id that doesn't match its identity, an unknown key (field 'entries.0.extra'), added '26/10/2026', identity.file '/abs/a.css' (field 'entries.0.identity.file')`.
- `loadBaseline on a repo without the file returns { version: 1, entries: [] }`.
- `serializeBaseline sorts by id, ends with one newline, and parse(serialize(b)) deep-equals b`.
- `saveBaseline writes serializeBaseline(b) to .izzy-ds/baseline.json, and throws BaselineError and writes nothing for an entry whose identity.file is '/abs/a.css'`.
- `withAccepted adds an entry with the reason 'Jane Doe: legacy colour, wave 3' and date '2026-10-26', and skips ids already present`.
- `withAccepted with reason 'because' throws BaselineError with field 'reason'`.
- `pruned removes unseen entries when ranSuccessfully is true, keeps them when false, and never adds`.
- `splitSuppressions moves a reasoned suppression out and passes its unit; a reasonless one stays failing as the same object with its message unchanged`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/baseline.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/check/baseline.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check/baseline.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/baseline.ts test/check/baseline.test.ts
git commit -m "feat(check): one baseline with occurrence- and configuration-aware identities"
```

### Task 9: Rendered-result cache

**Files:**
- Create: `src/check/cache.ts`
- Test: `test/check/cache.test.ts`

**Interfaces:**
- Consumes: Plan 0 `sha256`, `readTextSafe`, `writeFileSafe`, `CheckUnitResult`; `makeRepo` (Task 4, tests only).
- Produces:

```ts
export const CACHE_DIR = '.izzy-ds/cache';
export function cacheKey(platform: Platform, subject: string, tier: Tier): string;   // subject: a component name or '@platform'
export function readCache(root: string, key: string, digest: string): Promise<CheckUnitResult[] | null>;
export function writeCache(root: string, key: string, digest: string, results: CheckUnitResult[]): Promise<boolean>;
export const TRUST_CACHE_ENV = 'IZZY_DS_TRUST_CACHE';
export interface CacheUse { read: boolean; write: boolean }
export function cacheUse(root: string, env: NodeJS.ProcessEnv, wanted: CacheUse): Promise<{ use: CacheUse; unit?: CheckUnitResult }>;   // PR #10 C1
// src/check/git.ts (Task 12's helper)
export function trackedCacheFiles(root: string): Promise<string[] | null>;   // null outside a git work tree
```

- The file is `.izzy-ds/cache/rendered/<h>.json`, where `<h>` is the first 32 hex digits after the `sha256:` prefix of `sha256(key)`. It holds `{ version: 1, key, digest, results }`.
- `readCache` returns `null` when the file is absent, isn't valid JSON, fails the zod schema, or its `key` or `digest` differ.
- `writeCache` returns `false` and writes nothing when any result is `error` or `not-run`. Only `pass` and `fail` results are ever cached (v1 caches the rendered stage only; source rules always run).
- **Cache trust (PR #10 C1).** An entry is plain JSON whose key and digest anyone can compute, so a cache the repository controls could forge passing results. `cacheUse` decides, before the rendered stage reads or writes anything, how a run may use it, given what the run would do otherwise (`wanted`):
  - `trackedCacheFiles` lists every tracked path from the work tree's top, `git rev-parse --show-toplevel` then `git ls-files -z --full-name -- ':(top)'`, through Task 12's git helper (`execFile`, no shell, `cwd: root`), and matches in JS on folded segments (Plan 3's `fold`: NFC, then full case folding): an entry counts when its leading segments fold to the root's real path below the top and, below that, a `.izzy-ds` segment followed by `cache` (the cache path itself or anything under it). A pathspec can't do this: `:(icase)` folds ASCII only, so it misses `.izzy-dſ/cache/…` (U+017F, long s), and run in a root below the top git compares the root folder's part of each index path exactly, so it misses `SITE/.izzy-ds/cache/…`; a case-insensitive file system checks each of these, like `.IZZY-DS/Cache/…`, out into the real cache. Paths come back root-relative, in the index's spelling. When git fails, `git rev-parse --is-inside-work-tree` decides; if git can't answer either, a `.git` entry in the root or above still counts as a work tree, so git refusing a repo (dubious ownership) never reads as "no repo".
  - First, the cache's own path: an `lstat` of `.izzy-ds`, `.izzy-ds/cache` and `.izzy-ds/cache/rendered`, and a `readdir` (`withFileTypes`) of the entries. Any symlink, a segment that isn't a directory, or an entry that isn't a regular file turns the whole cache off for the run (no reads, no writes) with not-run `core:cache`, detail `the rendered cache path <path> is a symlink; the cache is ignored — replace it with a real directory` (`is not a directory` likewise; for an entry, `is a symlink` or `is not a regular file` and `— delete it`). A committed `.izzy-ds/cache -> ../seed` would otherwise serve forged entries the git test never sees: its pathspec matches neither the link nor its target. A segment that doesn't exist yet is fine. The rendered cache lives only under the root, so that is the one cache root checked.
  - Anything tracked (committed or staged) turns the whole cache off for the run, reads and writes: not-run unit `{ unit: 'core:cache', scope: 'core', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'cache files are committed to git (<first path>); the rendered cache is ignored — remove them from the index' }`. A root that isn't in a git work tree skips the test. git failing inside one turns the cache off too, with error unit `core:cache` (`can't list the cache files git tracks (<message>); the rendered cache is ignored`).
  - When `isCI(env)` is true, the cache is read only when `IZZY_DS_TRUST_CACHE` is exactly `1`. It's still written, so a CI job that restores the cache from storage untrusted PRs can't write can opt in. `check --help` documents the variable: set it only when untrusted PRs cannot write the restored cache.
  - git isn't asked when the run would neither read nor write.

- [ ] **Step 1: Write the failing tests**

- `write then read with the same digest returns the results`.
- `a different digest misses`.
- `bad JSON, a wrong key and version 2 all miss`.
- `results containing an error or a not-run are not written (returns false, no file)`.
- `the file lands at .izzy-ds/cache/rendered/<32 hex>.json`, and its name contains no `:`.
- (PR #10 C1, through `runCheck` in `test/check/rendered.test.ts`) `a symlink at .izzy-ds, .izzy-ds/cache, .izzy-ds/cache/rendered or one entry file → the adapter renders, the route fails, nothing behind the link is used or written`; `a file where a cache directory belongs, or a directory among the entries → ignored the same way`; `rendered cache files committed to git → none is read or written; not-run core:cache names the first one`; `only staged, under a nested .izzy-ds/cache/, or spelled in another letter case → ignored the same way`; `a git work tree with nothing tracked under .izzy-ds/cache/, or a root outside git → the cache is used`; `in CI the cache is read only with IZZY_DS_TRUST_CACHE=1, and it's always written`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/cache.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/check/cache.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check/cache.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/check/cache.ts test/check/cache.test.ts
git commit -m "feat(check): rendered-result cache keyed by input digests"
```

### Task 10: `runCheck` — stages, tiers, compat and evaluation

**Files:**
- Create: `src/check/report.ts`, `src/check/run.ts`
- Test: `test/check/run.test.ts`

**Interfaces:**
- Consumes:
  - Tasks 2, 4, 5 and 8, including `selectedPlatforms`, `offHostUnit` and `SelectedCoreCheckContext` (Task 4), and `CLOSURE_PLATFORMS` (Task 5).
  - Plan 0 `homeLayout`, `loadConfig`, `ConfigError`, `policiesOf`, `loadRegistry`, `RegistryError`, `evaluate`, `isCI`, `isRepoPath`, `loadCompat`, `compareTools`, `coreChecks`, `adapters`, and `RunCheckOptions`, whose `scope` is a `CheckScope` and whose `platforms` is the selection (omitted = every configured platform, `[]` = core only).
- Produces:

```ts
// src/check/report.ts
export interface PlatformCoverage {
  sourceUnits: number;
  states: string[];          // 'Component/state' rendered (fresh or cached)
  configs: string[];         // distinct configKey values (Task 4 parseRenderedUnitId)
  other: string[];           // rendered unit ids that are not component units (e.g. routes)
  cached: string[];          // components served from the cache
  notRun: string[];          // not-run unit ids
}
export interface Coverage { stages: Stage[]; affected: 'all' | Partial<Record<Platform, string[]>>; platforms: Partial<Record<Platform, PlatformCoverage>> }
export interface CheckReport {
  version: 1; tier: Tier; stages: Stage[]; scope: CheckScope;
  results: CheckUnitResult[];               // after reasoned suppressions are moved out; every finding in them is a FingerprintedFinding
  findings: FingerprintedFinding[];         // every failing finding
  suppressions: FingerprintedFinding[];     // reasoned inline suppressions (reported, never failing)
  evaluation: Evaluation;
  coverage: Coverage;
  complete: string[];                       // '<scope>:<stage>' pairs that ran fully; pruning uses them
  renderedComplete: Platform[];             // platforms whose platform-wide rendered work all passed or failed; rendered entries prune only there (PR #10 C7)
  withheld: string[];                       // sorted ids of findings dropped by the duplicate-id or bad-path rules; never pruned
}
export function buildCoverage(results: CheckUnitResult[], stages: Stage[], rendered?: { affected: Coverage['affected']; cached: Partial<Record<Platform, string[]>> }): Coverage;
// src/check/run.ts
export interface RunCheckDeps { adapters: readonly Adapter[]; coreChecks: readonly CoreCheck[]; compat: Compat }
export interface RunCheckExtras { readOnly?: boolean; deps?: Partial<RunCheckDeps>; host?: NodeJS.Platform; env?: NodeJS.ProcessEnv }   // host defaults to process.platform, env to process.env
export const LAST_REPORT_PATH = '.izzy-ds/cache/last-report.json';
export function stagesFor(tier: Tier, requested?: readonly Stage[]): Stage[];
export function runCheck(opts: RunCheckOptions, extras?: RunCheckExtras): Promise<CheckReport>;
```

`runCheck` behaviour, in order:
1. **Load inputs.**
   - `loadConfig` and `loadBaseline`: `ConfigError` and `BaselineError` propagate (the CLI maps them to exit 2). Every other failure becomes an `error` unit.
   - `checkPackageDir(root, config.packageDir)` (Task 5, PR #10 C5) right after `loadConfig`: a `packageDir` whose real path isn't its spelling (a spelling alias or a symlink) is a `ConfigError` and propagates the same way.
   - `loadRegistry(join(root, layout.registryRoot))`: its raw `ENOENT` rejection (no registry file) gives `null`. A `RegistryError` (invalid content) is error unit `core:registry` with the error's message as detail, and so is any other failure.
   - `loadSpecs(root, layout.specs)`: each problem becomes fail unit `core:spec-file:<file>` (scope `core`, stage `spec`) with one finding: rule `core/spec-format`, `stage: 'spec'`, `file`, `line`, `symbol` = the problem's field, `snippet` = its message, `message` = its message.
2. **Stages.** `stagesFor`: `edit` → `['source']`; `pr` and `nightly` → `['freshness','spec','source','rendered']`. `requested` intersects with that list, and the order stays fixed.
3. **Platforms and adapters.**
   - The selection is `selectedPlatforms(config, opts.platforms)`. A name in `opts.platforms` that `config.platforms` lacks is error unit `<p>:platform` with detail `not configured in .izzy-ds/config.json`.
   - Run `prepareAdapters` with `platforms: opts.platforms` and `host` (keeping its errors).
   - A ready platform *runs* `source` when it's in the stages and, in `edit`, `scope.all` or some scope file matches its `source` globs. It runs `rendered` when that's in the stages.
   - An off-host adapter (`onHost` false) gets `offHostUnit(p, '<p>:<stage>', stage)` for each stage it runs, and is never passed to the source or rendered stage.
   - Compat runs only for on-host platforms that run `source` or `rendered`. Call `toolVersions(root, stages)` (`stages`: the adapter stages this platform runs), then compare every key of `installed`: a key missing from `compat.tools` is error unit `<p>:compat:<tool>` with detail `<tool> is not pinned in compat.json`, and the rest go through `compareTools(installed, compat, those keys)`. The same result is the rendered stage's `tools` (Task 11), so `toolVersions` is called at most once per platform, and never for one that runs neither stage.
   - Each `compareTools` issue is error unit `<p>:compat:<tool>` with detail `<tool> <installed> installed, compat.json requires <expected>` (or `<tool> is not installed; compat.json requires <expected>` when the value is null or empty).
   - For a web tool the detail goes on with how to install it (W1 Next.js run, L2; `src/check/install-hint.ts`): the hint `install it in <packageDir>: <add> <tool>@<expected>`, joined by `withHint` (`src/check/hints.ts`: the detail without its final full stop, `; `, the hint; every hint appender joins through it), `<add>` from the nearest lockfile from `packageDir` up to the repo root: `package-lock.json` → `npm install --save-dev --save-exact`, `pnpm-lock.yaml` → `pnpm add -D -E`, `yarn.lock` → `yarn add -D -E`, `bun.lock` or `bun.lockb` → `bun add -d -E`; npm without one. iOS and Android tools aren't npm packages: no hint until Plans 5 and 6 give theirs.
   - A throw is error unit `<p>:compat`.
   - A platform with any compat error runs no source or rendered stage.
4. **Graph.** Run `getGraph` with the ready adapters when `spec` or `rendered` is in the stages, and append `graph.errors`.
5. **Core checks.** `freshness` checks, then `spec` checks, each with a `SelectedCoreCheckContext` `{ root, config, registry, specs, tier, scope, selection: { platforms: selection, host } }`. A throw is error unit `core:<check.name>`. When `opts.platforms` is given, a core-check unit whose scope is a platform outside it is dropped.
6. **Source.** Only on-host platforms that run `source` (step 3) and passed compat.
   - In `edit`, with `scope` passed through.
   - In `pr` and `nightly`, with `{ all: true }`.
   - A throw is `<p>:source`. No units gives not-run `<p>:source:none` (detail `adapter returned no results`).
7. **Rendered.** For on-host platforms that run `rendered` and passed compat, `adapter.run(ctx, 'rendered')` with `{ all: true }`, same error and none rules. Task 11 replaces this step. Before it, when some rendering platform is resolved, `cacheUse` (Task 9) decides what the stage may read and write: `wanted` is `{ read: tier !== 'nightly', write: !readOnly }`, and its `core:cache` unit, if any, joins the results.
8. **Evaluation.**
   - **Paths.** A unit with a finding whose `file` is set and fails `isRepoPath` becomes an `error` unit (findings dropped) with detail `finding path is not repo-relative POSIX: <file>`, so the report and baseline never store such a path.
   - `fingerprintAll` over every original finding before `splitSuppressions`, so a suppression gaining a reason never shifts another finding's occurrence. `splitSuppressions` keeps the same objects, so the map lookups hit.
   - Replace every finding in `results` and `suppressed` with its `FingerprintedFinding` copy `{ ...f, id, identity, baselined }`. A copy whose finding has a `suppression` with no reason gets its `message` prefixed `suppressed without a reason: `; its `id` stays the one computed from the original.
   - Then `evaluate(results, policies of active scopes, f => (f as FingerprintedFinding).baselined, { ci: isCI(extras.env) })`. `evaluation.newFindings` and `observed` therefore hold the copies, with their `id`. `formatHuman` prints `skippedLocally` units as `CI-ONLY` lines (Task 12).
   - Active scopes: `core` when `freshness` or `spec` ran, every selected platform when the tier isn't `edit` and `source` or `rendered` ran, plus every scope that has a unit. A platform outside `opts.platforms` (when given) is never active, so it gets no synthetic `<p>:none`.
9. **`complete`.** For active scopes and the `freshness`, `spec` and `source` stages: only when the tier isn't `edit`, there's at least one unit, and every unit is `pass` or `fail`.
   - No `<scope>:spec` pair is complete when `loadSpecs` rejects (`core:specs`), the registry can't be read (`core:registry`), or `loadSpecs` reports **any** problem: a spec it excluded (a missing required heading, for one), couldn't read or found invalid was never checked, so its spec-stage entries can't be judged fixed (PR #10 C6).
   - `<p>:spec` is never complete when `p` is in both `graph.unresolved` and `CLOSURE_PLATFORMS` (Task 5; `['web']` in v1). For such a ready, on-host platform, `dependencies()` returned `null` or an unusable result (Task 5), which leaves no error unit of its own. Its spec-stage findings were computed without the import closure (Task 7's `ownedFiles` falls back to the implementation file), so `--update-baseline` must not prune them. A platform outside `CLOSURE_PLATFORMS` is always unresolved in v1 (iOS and Android return `null` by design), and its spec stage stays prunable. Otherwise its baseline could never shrink.
   - **`renderedComplete`** (PR #10 C7). A rendered entry is judged by the units at its state, which prove nothing beside a platform-wide gap. When the tier isn't `edit` and the rendered stage ran with a graph, an active platform `p` that is ready is listed when it has at least one rendered unit and every platform-wide one passed or failed. Platform-wide: every rendered unit of `p` except a coverage unit (`<p>:coverage:…`, which names a spec'd component's state) and a component unit whose component has a spec listing `p`. So routes, aggregate checks (`web:rendered:storybook-a11y`), `<p>:rendered`, `<p>:rendered:none`, off-host not-runs and spec-less gallery entries (screens) all count. Without a graph nothing is known to be spec'd, and no platform is listed.
10. Unless `readOnly`, write the report to `LAST_REPORT_PATH` via `writeFileSafe`.

- [ ] **Step 1: Write the failing tests** (stub adapters and stub core checks injected through `extras.deps`, with `coreChecks: []` unless a test names its stub checks, so the registered checks of Tasks 6 and 14 never run here; compat is a test object)

- `stagesFor('edit')` → `['source']`; `stagesFor('pr')` → all four in order; `stagesFor('nightly', ['spec','freshness'])` → `['freshness','spec']`; `stagesFor('edit', ['rendered'])` → `[]`.
- `edit with files ['src/a.css'] runs only web source with that scope; ios is not evaluated, and ios toolVersions is never called; exitCode 0`.
- `pr records call order: freshness check, spec check, web source with {all:true}, web rendered`.
- `a core check that throws → error 'core:<name>', exitCode 2`.
- `run() throwing on source → error 'web:source', exitCode 2`.
- `toolVersions { stylelint: '17.15.0' } against compat 17.16.0 → error 'web:compat:stylelint' with detail 'stylelint 17.15.0 installed, compat.json requires 17.16.0; install it in .: npm install --save-dev --save-exact stylelint@17.16.0'; web run() never called; exitCode 2`.
- `toolVersions { foo: '1.0.0' } with foo absent from compat.tools → error 'web:compat:foo' with detail 'foo is not pinned in compat.json'; exitCode 2`.
- `toolVersions throwing → error 'web:compat'; web run() never called`.
- `a registry file that isn't valid JSON (loadRegistry rejects with RegistryError) → error 'core:registry' whose detail is the error's message; exitCode 2`. `No registry file (ENOENT) → no core:registry unit, and the core checks receive registry null`.
- `an adapter finding with file '/abs/a.css' → its unit is error with detail 'finding path is not repo-relative POSIX: /abs/a.css'; exitCode 2`.
- `a reasonless suppression → its report finding's message starts with 'suppressed without a reason: ', and its id equals fingerprintAll's id for the original finding`.
- `an adapter returning [] for source → not-run 'web:source:none'; exitCode 1 at strict and 0 at observe`.
- `a malformed spec → fail 'core:spec-file:specs/components/button.md' with one finding: rule 'core/spec-format', stage 'spec', symbol = the problem's field, snippet = its message`.
- `a finding whose id is in the baseline → baselined true, exitCode 0 at strict`. `A new finding at level baseline → 1`. `At observe → 0, and it is in evaluation.observed`.
- `two identical findings, one gaining a suppression reason: the other's id equals the id it had when neither had a reason`.
- `complete contains 'core:spec' and 'web:source' after a clean pr run; drops 'web:source' when one web source unit is error; is [] in edit`.
- `readOnly creates nothing under .izzy-ds/`. `Otherwise .izzy-ds/cache/last-report.json parses to the returned report`.
- `role consumer reads specs from .izzy-ds/home/specs and the registry from .izzy-ds/home/tokens-dist/registry.json`.
- `stages ['freshness'] in pr (what doctor runs) → no synthetic not-run for built platforms, and no toolVersions call`.
- `invalid config rejects with ConfigError`. `An invalid baseline rejects with BaselineError`.
- `dependencies() throwing → exactly one 'web:dependencies' error unit`.
- `dependencies() returning null for web in a clean pr run → complete lacks 'web:spec' (and keeps 'web:source'), so --update-baseline leaves web's spec-stage entries alone`.
- `ios dependencies() returning null (its v1 design) in a clean pr run on a web+ios repo → complete contains 'ios:spec', and --update-baseline prunes a stale ios spec-stage entry`.
- `platforms ['ios'] on a web+ios repo → the web stub records no call at all, no result or evaluated unit has scope 'web' (no 'web:none'), ios source and rendered run, and the core checks receive selection { platforms: ['ios'], host }`.
- `platforms [] → only the core checks run: no stub records a call, every result has scope 'core', and no '<p>:none' unit is evaluated`.
- `platforms ['android'] on a web+ios repo → error unit 'android:platform'; exitCode 2`.
- `host 'linux', web+ios configured, an ios stub whose hosts is ['darwin'], pr → ios toolVersions and run are never called; not-run 'ios:source' and 'ios:rendered' with requires 'ci-environment' and detail 'runs on darwin'; no 'ios:compat:*' unit; web runs normally`.
- `that Linux run with extras.env { CI: 'true' } and ios strict → exitCode 1, never 2; with extras.env {} → 0, and both ios units are in evaluation.skippedLocally; with platforms ['web'] → 0 and no ios unit`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/run.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `report.ts` and `run.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/report.ts src/check/run.ts test/check/run.test.ts
git commit -m "feat(check): runCheck orchestrator with stages, tiers, compat errors and evaluation"
```

### Task 11: Rendered stage — selection, state coverage and caching

**Files:**
- Create: `src/check/rendered.ts`
- Modify: `src/check/run.ts` (step 7 calls `runRenderedStage`, and coverage gets `affected` and `cached`)
- Test: `test/check/rendered.test.ts`

**Interfaces:**
- Consumes: `affectedComponents`, `componentDigest`, `platformDigest`, `DigestExtras` (Task 5); `cacheKey`, `readCache`, `writeCache` (Task 9); `parseRenderedUnitId` (Task 4); `createDigester`, `canonicalJson`.
- Produces:

```ts
export interface RenderedStageInput {
  root: string; tier: Tier; scope: CheckScope; graph: DependencyGraph; specs: Spec[];
  prepared: PreparedAdapter[]; digester: Digester;
  extras: Partial<Record<Platform, DigestExtras>>;   // tools = the toolVersions result from runCheck's compat step; compat = sha256(canonicalJson(compat)); host = { platform, arch } of the run (RunCheckExtras.host/arch)
  readOnly: boolean;
  cache?: CacheUse;                                  // what cacheUse allows (Task 9, PR #10 C1); absent: read and write
}
export interface RenderedStageOutput { results: CheckUnitResult[]; affected: 'all' | Partial<Record<Platform, string[]>>; cached: Partial<Record<Platform, string[]>> }
export function runRenderedStage(input: RenderedStageInput): Promise<RenderedStageOutput>;
export function stateCoverage(specs: Spec[], platform: Platform, components: string[], results: CheckUnitResult[]): CheckUnitResult[];
```

Per platform `p` in `prepared` (`runCheck` passes only selected, on-host platforms that passed compat):
- **Targets:** every component on `p` when the tier is `nightly`, `scope.all`, or `p` is in `graph.unresolved` (no import closures, so nothing can narrow its work; PR #10 C4). Otherwise `affectedComponents(graph, scope.files)[p]` ∪ the `scope.components` that list `p`. Targets and `toRun` are sorted and unique.
- **Cache lookup (resolved `p` only, never on `nightly`, and only when `cache.read`):** read `cacheKey(p, name, tier)` with `componentDigest` for each target, and `cacheKey(p, '@platform', tier)` with `platformDigest`. A platform in `graph.unresolved` never reads or writes the cache. On `nightly` the cache is written but never read, so `toRun` is every target and the adapter's `{ all: true }` results are never mixed with cached ones.
- **Adapter scope.** `toRun = targets − hits`.
  - `{ all: true }` when the tier is `nightly`, when `p` is in `graph.unresolved` (in every tier and scope; PR #10 C4), or when `scope.all` and there are no hits.
  - On a `@platform` hit: `{ all: false, files: [], components: toRun }`, and no call at all when `toRun` is empty. That is the only case the adapter isn't called.
  - **Without a `@platform` hit the platform-wide work is owed** (PR #10 C2), whatever the change: the last result for it may hold a failing route or screen that no entry kept. The call always happens, as `{ all: false, files, components: toRun }`, where `files` is:
    - `sourceFiles[p]` when `scope.all`, or when a scope file is a global input of `p` (`globalInputPlatforms`), so the routes re-run and are re-cached;
    - otherwise the scope files matching any of `p`'s glob lists (`source`, `generated`, `components`, `galleries`, `translations`), plus the source files and spec-less gallery files whose import closure (`sourceClosures[p]`, `speclessGalleries[p]`) holds a scope file. So a changed or added screen is in `files` (PR #10 C3);
    - `sourceFiles[p]` when that leaves nothing;
    - and the call is `{ all: true }` instead when `sourceFiles[p]` is empty too.
  - **The `@platform` contract (Plans 4–6):** a call with `all` or non-empty `files` renders every route (all platform-wide work), so its non-component units are the whole platform-wide result. A call with empty `files` renders none.
- **Storing results.**
  - Component units (`parseRenderedUnitId` not null) are grouped by component. Each component in `toRun` is written to the cache when it returned at least one unit and all its units are `pass` or `fail`.
  - Other units are written under `@platform` when the call included files or `all`.
  - **A platform-wide gap stores nothing:** when the call returned any non-component unit whose outcome isn't `pass` or `fail` (e.g. `web:rendered:storybook-a11y` not-run), nothing is written for that platform in that run, neither components nor `@platform`. Served from the cache, the components would pass while the gap disappeared.
  - An entry is written only when its inputs digest the same after the render as before (a fresh digester), so a file saved mid-render never leaves a result keyed to inputs it may not have seen.
  - Nothing is written when `readOnly`, or when `cache.write` is false.
  - A unit of a gallery entry with no spec on `p` (a screen) is platform-wide work: never written, and a call that rendered one never writes `@platform`, so the next run renders the routes and screens again. One that isn't `pass` or `fail` stores nothing for the platform, as above.
- **Errors:** a throw, or a digest that rejects (a refused path), gives `<p>:rendered`. Components requested but no units returned gives not-run `<p>:rendered:none`.
- **Unaffected:** a platform whose stage ends with no unit at all (an `@platform` hit holding no unit with every target served, or a files-only call that returned `[]`) gets `{ unit: '<p>:rendered:unaffected', scope: p, stage: 'rendered', outcome: 'pass', findings: [], detail: 'no component or route is affected by this change' }`.
- **`stateCoverage`:** for every rendered component (`toRun` plus hits) and every spec state with no unit for that `(component, state)`, emit `{ unit: '<p>:coverage:<Name>/<state>', scope: p, stage: 'rendered', outcome: 'not-run', findings: [], detail: 'no rendered unit for this state' }`. A state is covered when `parseRenderedUnitId` finds **any** unit for that `(component, state)`, whatever its check, outcome or `requires`, since the unit's existence proves the gallery entry exists. Skip the whole platform only when it has **no component unit at all** in this run (fresh or cached) and returned a non-component unit (one `parseRenderedUnitId` rejects) that is `not-run` or `error` **and has no `requires: 'ci-environment'`**, because that unit already explains the gap. Beside any component unit, a missing state is a real gap. After a failed call (a throw or `<p>:rendered:none`), coverage covers only the components served from the cache: the failed unit explains the requested ones.
- **Matrix:** the render matrix per tier (§7.1 table) is the adapters' job, since they receive `tier`. The tier is part of the cache key, so matrices never mix.

- [ ] **Step 1: Write the failing tests**

Setup (test inputs):
- The web stub's `dependencies` is `{ 'src/components/Button.tsx': ['src/components/Icon.tsx'] }`.
- Specs: Icon, Button (from Icon), FormRow (pattern, from Button) and Card, each with states `default` and `disabled`.
- `run('rendered', scope)` returns one `pass` unit per requested state at config `izzy,light,ltr,default,en`, plus `web:rendered:route-home` when `files` is non-empty or `all`.

Cases:
- `pr with files ['src/components/Icon.tsx'] → run called once with { all: false, files: ['src/components/Button.tsx', 'src/components/Icon.tsx'], components: ['Button','FormRow','Icon'] }`. `Button.tsx` is there because its import closure holds `Icon.tsx` (a source file a changed file reaches, Review I2).
- `nightly with a narrowed scope → run called with { all: true }`.
- `two identical nightly runs → run called twice, no unit id appears twice in the second run's results, and coverage.platforms.web.cached is []` (Review Focus 3).
- `pr with scope { all: false, files: ['src/components/Icon.tsx'], components: ['Icon', 'Card'] } → run's components are ['Button','Card','FormRow','Icon']` (sorted, unique union).
- `run() throwing on rendered → error 'web:rendered'`. `run() returning [] when components were requested → not-run 'web:rendered:none'`.
- `a second identical pr run with scope all → run not called, identical results, coverage.platforms.web.cached = ['Button','Card','FormRow','Icon']`.
- `editing Icon.tsx between runs → components ['Button','FormRow','Icon'], and Card comes from the cache`.
- `a tool version change between runs → everything re-renders` (Review Focus 3).
- `pr then nightly → nightly reuses nothing` (Review Focus 3).
- `ios with dependencies null → nothing for ios under .izzy-ds/cache/rendered/, and every run renders all ios components`.
- `a component with an error unit isn't cached and re-renders next run`.
- `Button's 'disabled' state missing from the results → not-run 'web:coverage:Button/disabled' with scope 'web' and stage 'rendered'`. `A unit with a non-five-part config text 'web:rendered:Button/disabled@dark-rtl-largest' (test input) covers that state` (no coverage unit).
- `a non-component not-run unit (no gallery) → no web:coverage:* units`.
- `the route unit is cached under @platform and re-runs after src/locales/fr.json changes`.
- (PR #10 C2) `no source files, components cached and @platform withheld by a failing screen → an identical rerun still renders it ({ all: true }); both exit 1`. `no target, no file and no @platform hit → the platform-wide work still runs with every source file, never unaffected`.
- (PR #10 C3) `a new spec-less gallery file joins the platform digest: behind every component hit, the screen is rendered`; `a narrowed run adding a spec-less gallery file → the call includes the file`; `a file in a spec-less gallery file's import closure changing → @platform misses; a narrowed run names the gallery file`.
- (PR #10 C4) `web with dependencies() null → { all: true } for a narrowed run that reaches nothing, or names one component; never unaffected`.
- `readOnly → nothing written under .izzy-ds/cache/rendered/`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/rendered.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `runRenderedStage` and `stateCoverage`, and call them from `runCheck`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/check && npx tsc --noEmit`
Expected: PASS, including the Task 10 tests.

- [ ] **Step 5: Commit**

```bash
git add src/check/rendered.ts src/check/run.ts test/check/rendered.test.ts
git commit -m "feat(check): graph-selected rendered stage with state coverage and caching"
```

### Task 12: `izzy-ds check` command

**Files:**
- Create: `src/check/git.ts`, `src/check/format.ts`, `src/check/baseline-ops.ts`, `src/cli/commands/check.ts`
- Modify: `src/cli/program.ts` (one `register` line)
- Test: `test/check/git.test.ts`, `test/check/format.test.ts`, `test/cli/check.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `CheckReport`, `LAST_REPORT_PATH`, `RunCheckExtras` (Tasks 10–11); the Task 8 API; `renderedUnitId`, `parseRenderedUnitId`, `CommandIO`, `exitCodeTwo`, `fakeIO` (Task 4); Plan 0 `isCI`, `isRepoPath`.
- Produces:

```ts
// src/check/git.ts
export class GitError extends Error {}
export function changedInWorkingTree(root: string): Promise<string[]>;
export function changedSince(root: string, base: string): Promise<string[]>;
// src/check/format.ts
export function shortId(id: string): string;              // first 12 hex chars after 'sha256:'
export function formatHuman(report: CheckReport): string;
// src/check/baseline-ops.ts
export class CheckUsageError extends Error {}
export function ranSuccessfullyIn(report: CheckReport): (e: BaselineEntry) => boolean;
export function updateBaseline(root: string, report: CheckReport): Promise<BaselineEntry[]>;   // removed entries; writes only if any
export function acceptFinding(root: string, idPrefix: string, reason: string, date: string): Promise<BaselineEntry>;
// src/cli/commands/check.ts
export interface CheckCliOptions { tier: string; stage?: string[]; platform?: string[]; coreOnly?: boolean; files?: string[]; changed?: boolean; base?: string; json?: boolean; updateBaseline?: boolean; accept?: string; reason?: string }
export function checkCommand(opts: CheckCliOptions, io: CommandIO, extras?: RunCheckExtras): Promise<0 | 1 | 2>;
export function register(program: Command): void;
```

- **git**, via `execFile` from `node:child_process` (no shell), always with `cwd: root`:
  - `changedInWorkingTree` is `git diff --name-only --no-renames --relative -z HEAD` ∪ `git ls-files --others --exclude-standard -z`.
  - `changedSince` is `git merge-base <base> HEAD`, then `git diff --name-only --no-renames --relative -z <sha>`.
  - `--no-renames` lists both sides of a rename. `--relative` (and `ls-files`' default) makes every path relative to `root` and drops paths outside it, so the paths match the root-relative globs when `root` is below the git top level.
  - A `base` starting with `-` throws `GitError` before git runs.
  - A non-zero exit throws `GitError` with git's first stderr line. When `git merge-base` exits non-zero with empty stderr (no common ancestor, e.g. a shallow clone), the message is `no merge base between <base> and HEAD (shallow clone? fetch more history)`; any other empty stderr gives `git <subcommand> exited <code>`.
  - `execFile` failing with `ENOENT` throws `GitError('git is not installed or not on PATH')`.
  - **Every kit git call is hardened, in the one runner** (PR #14 Codex round 3, P1: reading HEAD lazily fetched a missing blob from a promisor remote and ran its `core.sshCommand`): argv starts `-c protocol.allow=never -c core.fsmonitor=false` (no transport, so nothing a repository configures can run a command; no fsmonitor hook), and the env sets `GIT_NO_LAZY_FETCH=1` (git 2.44+; `protocol.allow=never` covers older gits down to the 2.36 minimum) and `GIT_TERMINAL_PROMPT=0`. `committedBytes` reads a HEAD blob with `git cat-file blob HEAD:./<path>`; a missing object, or any failure, gives null, so the rule that asked doesn't apply (fail closed). Tests: every call's argv and env (the recursive `ls-files --recurse-submodules` included); a real partial clone whose promisor remote's `core.sshCommand` is a marker script never runs it.
  - **The git it runs is an absolute path, never a bare `git`** (PR #15, Plan 3 P1: npm and npx put `<folder>/node_modules/.bin` first on PATH, so a `node_modules/.bin/git` committed to the repository ran before any trust check; Windows also looks in the working folder first). The boundary (PR #15 third Codex review): the environment is the user's own and trusted, like git's configuration, so only what package managers inject is removed. `findGit({ pathEnv, platform })` walks PATH in order and skips an entry that is empty or relative (the working folder) or whose spelling or real path has a `node_modules` segment (folded); the first regular, executable `git` there (on Windows only `git.exe`) whose real path has none either is the one, returned with the PATH entries kept. `gitExecutable()` resolves it once per process for each PATH; every call spawns it, and git's own children get only the kept PATH entries (and, on Windows, `NoDefaultCurrentDirectoryInExePath=1`). A PATH entry the user set (direnv's included), `GIT_DIR`, `GIT_WORK_TREE` and `GIT_EXEC_PATH` are honoured. None found: `GitError('git is not installed or not on PATH outside node_modules folders: …; install git, or put its folder on PATH')`, and `committedBytes` gives null. Tests: a planted `node_modules/.bin/git` first on PATH never runs while every kit call works; with only node_modules, empty and relative entries, the refusal; a user-set `<repo>/bin` and `GIT_EXEC_PATH` are honoured; on Windows only `git.exe`.
- **`ranSuccessfullyIn`:** source-kind entries need `<scope>:<stage>` in `report.complete`. A rendered entry needs its platform in `report.renderedComplete` (Task 10; PR #10 C7: no platform-wide rendered unit, spec-less screens included, that is anything but `pass` or `fail`). It then counts as ran when at least one report unit exists whose `parseRenderedUnitId` result, ignoring `check`, has the entry's `platform`, `component` and `state` and the `configKey` of `renderedUnitId(platform, component, state, config)`, and every such unit (any check) is `pass` or `fail`. The entry carries no check (§7.5 identity), so a not-run `#snapshot` or `#screenshot` unit at that state keeps every entry at that state. `updateBaseline` prunes with `seen = ids of report.findings ∪ report.withheld` (an entry whose finding was dropped by the duplicate-id or bad-path rule is never pruned). **A run that exits 2 prunes nothing** (PR #10 C7): `updateBaseline` returns `[]` for such a report without reading or writing the baseline, and `checkCommand` prints `baseline: not updated — the run had errors` instead of `baseline: removed <n>`, so the baseline bytes stay as they were.
- **`acceptFinding`:**
  - Reads `LAST_REPORT_PATH`; if it's missing, throws `CheckUsageError('no previous run; run izzy-ds check first')`.
  - Validates `REASON`.
  - The prefix needs at least 8 hex chars, or the full id. It must match exactly one `report.findings` id, and that finding must not already be baselined. Each failure is a `CheckUsageError` with its own message.
  - Then `withAccepted` and `saveBaseline`. `checkCommand` prints `baseline: accepted <shortId> <rule>` and returns 0.
- **Options:**
  - `--tier <edit|pr|nightly>` (default `pr`), `--stage <stages...>`, `--platform <platforms...>` (only these platforms; core stages still run), `--core-only` (core stages only), `--files <paths...>`, `--changed`, `--base <ref>`, `--json`, `--update-baseline`, `--accept <id>`, `--reason <text>`.
  - The help ends with an `Environment:` section (`addHelpText('after', …)`, lines within 80 columns) naming `IZZY_DS_TRUST_CACHE=1`: in CI, reuse the rendered results of a restored `.izzy-ds/cache/` (CI otherwise renders again); set it only when untrusted PRs cannot write the restored cache (Task 9, PR #10 C1).
  - `checkCommand` validates every flag before it loads config, git or the baseline, so a usage error never depends on the repo's state.
  - Each of these exits 2:
    - a `--tier` value outside `edit`, `pr`, `nightly`, with the message `unknown tier <t>; expected edit, pr or nightly`;
    - a `--stage` value outside the four stages, with `unknown stage <s>; expected freshness, spec, source or rendered`;
    - a `--platform` value outside `web`, `ios`, `android`, with `unknown platform <p>; expected web, ios or android`;
    - a `--files` value that fails `isRepoPath`, with `--files takes repo-relative POSIX paths: <p>`;
    - `--platform` with `--core-only`; `--files`, `--changed` and `--base` used together;
    - `--accept` without `--reason`; `--accept` combined with `--stage`, `--platform`, `--core-only`, `--files`, `--changed`, `--base`, `--json` or `--update-baseline`;
    - `--update-baseline`, `--core-only` or a `rendered`/`spec`/`freshness` stage in the `edit` tier;
    - `--changed` when `isCI(io.env)` is true, with `--changed is for local runs; use --base <ref> in CI`.
- **Platforms:** `--core-only` passes `platforms: []`, `--platform` passes its values deduplicated, and neither leaves `platforms` out (every configured platform).
- **Scope:** `--files`, `--changed` and `--base` give `{ all: false, files, components: [] }`; otherwise `{ all: true }`.
- **Environment:** `checkCommand` calls `runCheck` with `{ ...extras, env: io.env }`, so CI detection everywhere in the command reads `io.env`.
- **Output:** with `--json`, `out` gets `JSON.stringify(report, null, 2)` and every other message goes to `err`. After stringifying, every character matching `/[\u007F-\u009F\p{Bidi_Control}\u2028\u2029]/u` (DEL, the C1 controls, the bidi controls, the line and paragraph separators, which `JSON.stringify` leaves literal and a terminal acts on) becomes its `\uXXXX` escape. They can only occur inside JSON strings, so the output parses to the same report (PR #10 C8). Otherwise `out` gets `formatHuman(report)`. With `--update-baseline`, the line `baseline: removed <n>` follows (on `err` with `--json`). The return value is `report.evaluation.exitCode`.
- **Error mapping:** `ConfigError` → `err` gets one line `config error at <field>: <message>`, return 2; a file-level one (field `(file)`: no config found) gets its message alone (`.izzy-ds/config.json not found …`), since no field of the config is at fault (PR #15). `BaselineError` → `baseline error at <field>: <message>`, return 2. `GitError` and `CheckUsageError` → their message, return 2. No stack traces.
- **`register`:** the subcommand uses `.exitOverride(exitCodeTwo)` (Task 4), so commander usage errors exit 2. The action sets `process.exitCode`. `src/cli/program.ts` gets `import { register as registerCheck } from './commands/check.js'` and one `registerCheck(program)` call.
- **`formatHuman`** lines, in this order (two spaces between fields):
  - `izzy-ds check · tier <tier> · stages <s1>, <s2>`
  - `ERROR    <unit>  <detail>` for each error unit.
  - `NOT-RUN  <unit>  <detail>` for each blocking not-run.
  - `FAIL     <unit>  <detail>` for each `evaluation.blockingFails` unit (a blocking fail with no findings; `detail` is the unit's `detail`, or `-` when absent).
  - `CI-ONLY  <unit>  <detail>` for each `evaluation.skippedLocally` unit.
  - `FAIL     <rule>  <location>  <message>  [<shortId>]` for each new blocking finding (`shortId` of its `id`).
  - `OBSERVE  …` in the same shape for observed findings.
  - `SUPPRESS <rule>  <location>  <reason>` for each reasoned suppression.
  - `coverage <p>  <n> source units · <c> components, <s> states, <k> configurations (<x> cached) · <o> other units`, one per platform.
  - Last: `<new> new · <b> baselined · <o> observed · <s> suppressed · <e> errors · <n> not-run (<bn> blocking) · <k> ci-only → exit <code>`, where `<n>` counts every not-run unit, the ci-only ones included.
  - A source `<location>` is `file:line`, `file` or `-`. A rendered one is `<platform> <component>/<state> @<brand>,<appearance>,<direction>,<textSize>,<locale>` (the five `render.config` fields, unencoded), followed by ` <element>` when present.

- [ ] **Step 1: Write the failing tests**

`git.test.ts` runs against a real temp repo (commits use `-c user.email=… -c user.name=…`):
- `changedInWorkingTree lists modified, staged, deleted and untracked files`.
- `changedSince('main') on a branch that renamed a.txt to moved.txt lists a.txt and moved.txt plus working-tree changes`.
- `an unknown ref throws GitError containing 'Not a valid object name'` (Review Focus 5; a shallow clone without the base ref fails this way).
- `on an orphan branch with no common ancestor, changedSince(root, 'main') throws GitError 'no merge base between main and HEAD (shallow clone? fetch more history)'` (Review Focus 5; a shallow clone without enough history fails this way).
- `with PATH stubbed to '' (vi.stubEnv), changedInWorkingTree throws GitError 'git is not installed or not on PATH'` (Review Focus 5).
- `with root one directory below the git top level, changedInWorkingTree and changedSince return root-relative paths and omit changes outside root`.
- `a directory that isn't a repo throws GitError`.
- `base '-x' throws without spawning git` (Review Focus 5).

`format.test.ts`: from one literal report with one error, one blocking not-run, one `blockingFails` unit, one `skippedLocally` unit, one new source finding, one rendered observed finding, one suppression and a web coverage block, expect the exact lines above. Spot-check:
- `FAIL     web/registry-only  src/a.css:12  raw value 13px in padding  [9f3a1c2b4d5e]`
- `FAIL     web:source:src/a.css  tool exited 1 with no findings` (the `blockingFails` line, above the finding lines)
- `CI-ONLY  ios:rendered:Button/disabled@izzy,dark,rtl,largest,en#snapshot  runs on darwin`, and the last line contains `· 1 ci-only →`.
- `0 new` is never printed as `-`.

`check.test.ts` drives `checkCommand` with stubs through `extras.deps` (with `coreChecks: []` unless a test names its stub checks) and `fakeIO`:
- `--json: out parses to the report, and the return value equals its exitCode`.
- `--changed with CI='true' → 2 with the message above`. `--changed with CI='false' → allowed`.
- `--base origin/main where that ref is missing → 2; err contains 'Not a valid object name'; runCheck never called` (Review Focus 5).
- `--files a --base main → 2`. `--files ../x → 2`. `--tier weekly → 2 with 'unknown tier weekly; expected edit, pr or nightly', in a repo without .izzy-ds/config.json`. `--tier edit --update-baseline → 2`. `--tier edit --stage rendered → 2`. `--tier edit --core-only → 2`.
- `--platform ios on a web+ios repo → the web stub records no call, and no report unit or finding has scope 'web'`.
- `--core-only → every report unit has scope 'core', and no stub records a call`.
- `--platform windows → 2 with 'unknown platform windows; expected web, ios or android'`. `--platform web --core-only → 2`. `Neither → web and ios both run`.
- `--update-baseline --platform ios → a baselined web source entry is kept, since web didn't run`.
- `--update-baseline after a pr run where a baselined source finding is gone → entry removed, out contains 'baseline: removed 1'`.
- `--update-baseline with a web source error unit → web source entries kept, and out says 'baseline: not updated — the run had errors'`.
- (PR #10 C7) `a run that exits 2 (an a11y aggregate error beside a passing Button) → nothing pruned, the baseline bytes unchanged, with or without --json`; `updateBaseline itself prunes nothing from a report that exits 2`; `a platform-wide not-run unit beside a passing Button unit → the rendered entry is kept; all passing → removed`; `a spec-less screen not-run beside a spec'd Button's passing unit → kept; the screen passing → removed (coverage gaps don't block)`.
- (PR #10 C6) `a spec loadSpecs excludes (a missing required heading) → --core-only --update-baseline keeps its unknown-token entries`.
- (PR #10 C8) `--json escapes C1 and bidi controls, U+2028, U+2029 and DEL as \uXXXX, and still parses to the same report`.
- (PR #10 C5) `a packageDir spelled in another letter case than on disk → 2 with 'config error at packageDir: "Apps/Web" is spelled "apps/web" on disk; use that'` (case-insensitive file systems); `a symlinked packageDir, or one under a symlink → 2 naming the real path`.
- (PR #10 C1) `check --help names IZZY_DS_TRUST_CACHE and when to set it`.
- `--update-baseline keeps a rendered entry when no unit ran at its (platform, component, state, configKey)`.
- `--update-baseline keeps a rendered entry when its state's component unit passed but its '#screenshot' unit is not-run, and removes it when both units pass`.
- `--accept <12-hex> --reason 'Jane Doe: legacy colour, wave 3' → entry added with today's date, out contains 'baseline: accepted <shortId> <rule>', return 0`.
- `--accept without --reason → 2`. `Reason 'because' → 2`. `Unknown or ambiguous prefix → 2`. `An already-baselined finding → 2`. `No last report → 2`.
- `invalid config → 2, and err is exactly one line 'config error at <field>: …'`. `An invalid baseline → 2, and err is exactly one line 'baseline error at <field>: …'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/git.test.ts test/check/format.test.ts test/cli/check.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `git.ts`, `format.ts`, `baseline-ops.ts` and the command, and add the `registerCheck` import and call to `src/cli/program.ts`**

- [ ] **Step 4: Run the tests, the type check and the built CLI**

Run: `npx vitest run && npx tsc --noEmit && npm run build && node dist/cli/index.js check --tier weekly 2>&1; echo "exit=$?"`
Expected: tests PASS, no type errors, then the line `unknown tier weekly; expected edit, pr or nightly` and the last line `exit=2`.

- [ ] **Step 5: Commit**

```bash
git add src/check/git.ts src/check/format.ts src/check/baseline-ops.ts src/cli/commands/check.ts src/cli/program.ts test/check/git.test.ts test/check/format.test.ts test/cli/check.test.ts
git commit -m "feat(cli): izzy-ds check with JSON output, git scopes and baseline updates"
```

### Task 13: Attestation records, context digest and `izzy-ds attest`

**Files:**
- Create: `src/check/token-values.ts`, `src/check/attest.ts`, `src/cli/commands/attest.ts`
- Modify: `src/cli/program.ts` (one `register` line)
- Test: `test/check/attest.test.ts`, `test/cli/attest.test.ts`

**Interfaces:**
- Consumes: `kebabName`, `loadSpecs` (Tasks 1–2); `getGraph`, `expandGlobs`, `galleryGlobs`, `matchesAny`, `createDigester`, `canonicalJson` (Task 5); `prepareAdapters`, `CommandIO`, `exitCodeTwo`, `fakeIO` (Task 4); Plan 0 `homeLayout`, `loadRegistry`, `RegistryError`, `ResolvedSet`, `writeFileSafe`, `sha256`, `isRepoPath`.
- Produces:

```ts
// src/check/token-values.ts — TokenResolver and tokenResolvers come from Plan 0 src/core/token-resolvers.ts
export function tokenValueDigests(set: ResolvedSet, names: string[]): Record<string, string>;
// src/check/attest.ts
export const REVIEWS_DIR = '.izzy-ds/reviews';
export type ReviewCommand = 'harden' | 'audit' | 'audit.native' | 'unslop' | 'polish';
export interface AttestationContext { digest: string; files: Record<string, string>; tokens: Record<string, string>; children: Record<string, string> }
export interface Attestation {
  version: 1; spec: string; date: string; impeccable: string;   // date YYYY-MM-DD; impeccable x.y.z
  commands: ReviewCommand[]; findings: { p0: number; p1: number };
  context: AttestationContext;
}
export class AttestationError extends Error { constructor(field: string, message: string); readonly field: string }
export function reviewPath(nameOrSpec: string | Spec): string;               // '.izzy-ds/reviews/<kebabName(name)>.json'; a name needs no Spec
export function serializeAttestation(a: Attestation): string;               // JSON.stringify(a, null, 2) + '\n', keys in the order of the Attestation type
export function auditsFor(platforms: Platform[]): ReviewCommand[];
export function validateCommands(commands: string[], platforms: Platform[]): ReviewCommand[];   // throws AttestationError
export interface ContextInput { root: string; config: Config; spec: Spec; specs: Spec[]; graph: DependencyGraph; resolved: ResolvedSet; digester: Digester }
export function computeContext(input: ContextInput): Promise<AttestationContext>;
export function parseAttestation(json: string): Attestation;                // throws AttestationError
export function changedInputs(recorded: AttestationContext, current: AttestationContext): string[];
// src/cli/commands/attest.ts
export interface AttestDeps { adapters: readonly Adapter[]; resolvers: readonly TokenResolver[] }
export interface AttestCliOptions { impeccable: string; commands: string[]; p0: string; p1: string }
export function attestCommand(specName: string, opts: AttestCliOptions, io: CommandIO, deps?: Partial<AttestDeps>): Promise<0 | 1 | 2>;
export function register(program: Command): void;   // izzy-ds attest <spec> --impeccable <x.y.z> --commands <list...> --p0 <n> --p1 <n>
```

Context (§7.6), over the spec's platforms that are built here:
- **`files`**, mapping each path to its digest (or `missing`):
  - The spec file, every `layout.foundations/**/*.md` file, `layout.product` and `layout.design`. `layout.sidecar` is not included: §7.6 lists only `PRODUCT.md` and `DESIGN.md`.
  - Per platform `p`: `graph.components[name].inputs[p].implementation` (the closure; just the implementation file on an unresolved platform), and `inputs[p].galleries` (the gallery files and their closure; the files alone on an unresolved platform).
  - Minus files matching any built platform's `generated` or `translations` globs (`matchesAny`). Translation files are deliberately left out of the attestation digest (§7.6), even when an import closure reaches them: copy changes are covered by the mechanical i18n checks (pseudo-locale pass, String Catalog gate, real-locale renders) and by human PR review, and including them would stale every review on each copy edit.
- **`tokens`:** `tokenValueDigests(resolved, union of spec.tokens[p])`. Each digest is `sha256(canonicalJson([[brand, appearance, value ?? null], …]))` over every permutation, sorted by brand then appearance.
- **`children`:** for each direct `builtFrom` name, the digest of the file at `reviewPath(name)`, or `missing` (including a dangling name with no spec). Only direct children are read, so cycles can't loop.
- **`digest`:** `sha256(canonicalJson({ files, tokens, children }))`.
- **`auditsFor`:** `['audit']` when web is among the platforms, plus `['audit.native']` when ios or android is.
- **`validateCommands`:** accepts exactly `harden`, then every audit from `auditsFor` (in that order), then `unslop`, then `polish`, then every audit again.
- **`changedInputs`:** the sorted labels `file:<path>`, `token:<name>` and `child:<Name>` whose digest differs or that appear on only one side.
- **`parseAttestation`:** zod strict validation, with the same field rule as Task 1. Every key of `context.files` passes `isRepoPath`.
- **`attestCommand`:**
  - Load config, registry and specs, and find the spec by `name` or kebab name. Unknown spec → 2. `loadRegistry`'s `ENOENT` gives `null` (which `prepareAdapters` then reports, so → 2); a `RegistryError` → 2 with its message.
  - Parse `--p0`/`--p1` as integers ≥ 0, check `--impeccable` against `^\d+\.\d+\.\d+$`, and run `validateCommands`. Any failure → 2.
  - `p0 + p1 > 0` → print `fix P0/P1 findings and re-run the reviews before attesting` and return 1, writing nothing.
  - `resolvers.length !== 1` → 2 with `no token resolver registered`.
  - `prepareAdapters` (tier `pr`, scope all) and `getGraph`. Any `prepareAdapters` error or `graph.errors` entry → 2 with its details. Otherwise the context would be computed with closures that `check` later resolves differently.
  - Compute the context, write `serializeAttestation(record)` via `writeFileSafe` with `date = io.today()`, print `wrote <path> (context <digest>)`, and return 0.
  - `register` uses `.exitOverride(exitCodeTwo)`, as `check` does. `src/cli/program.ts` gets `import { register as registerAttest } from './commands/attest.js'` and one `registerAttest(program)` call.

- [ ] **Step 1: Write the failing tests** (temp repo, stub adapters, and a stub resolver over two permutations, `izzy/light` and `izzy/dark`; all test inputs)

`attest.test.ts`:
- `auditsFor(['web'])` → `['audit']`; `(['ios','android'])` → `['audit.native']`; `(['web','ios'])` → `['audit','audit.native']`.
- `validateCommands` accepts `harden audit unslop polish audit` for web.
- It rejects, with field `commands`: `harden unslop polish audit`, `harden audit unslop polish` (no final audit), `harden audit polish audit` (unslop missing), `harden unslop audit polish audit` (unslop before the audits), and `audit.native` in a web-only repo.
- `computeContext.files keys` are exactly: the Button spec, `specs/foundations/color.md`, `PRODUCT.md`, `DESIGN.md`, `src/components/Button.tsx`, `src/components/Icon.tsx` and `src/components/Button.stories.tsx`. Setup: `translations: ['src/locales/*.json']`, `generated: ['src/generated/**']`, and the web stub's closure for `Button.tsx` is `['src/components/Icon.tsx', 'src/locales/en.json', 'src/generated/tokens.ts']`. Neither `src/locales/en.json` nor `src/generated/tokens.ts` is a key.
- `the digest is identical across two computations`.
- `the digest changes for each of: the spec, a foundations spec, PRODUCT.md, DESIGN.md, Button.tsx, Icon.tsx, Button.stories.tsx, the dark value of an allowlisted token, Icon's review file`.
- `the digest stays the same when an unreferenced token's value, Card.tsx, src/locales/en.json (in Button's closure) or src/locales/fr.json changes`.
- `ios unresolved → the only ios file is Sources/DesignSystem/Button.swift`.
- `children: 'missing' when Icon has no review file, and for a dangling built-from name with no spec`. `Cycle Button ↔ Icon, both with review files: Button's children are { Icon: <digest of icon.json> } and Icon's are { Button: <digest of button.json> }` (Review Focus 4).
- `reviewPath('TextField')` and `reviewPath(<TextField spec>)` both return `'.izzy-ds/reviews/text-field.json'`.
- `changedInputs` lists `['file:src/components/Button.tsx', 'token:color.action.primary']` after those two change.
- `parseAttestation` rejects, naming the field: an unknown key, `date '26/10/2026'`, `impeccable 'latest'`, `p1 -1`, a `context.files` key `'/etc/x'`.
- `serializeAttestation` ends with one newline, uses two-space indentation, lists keys in the type's order, and `parseAttestation(serializeAttestation(a))` deep-equals `a`.

`test/cli/attest.test.ts`, with `fakeIO`:
- `attest Button --impeccable 4.7.0 --commands harden audit unslop polish audit --p0 0 --p1 0` writes `.izzy-ds/reviews/button.json`. It deep-equals `{ version: 1, spec: 'Button', date: io.today(), impeccable: '4.7.0', commands: [...], findings: { p0: 0, p1: 0 }, context }` and returns 0.
- `--p1 1 → 1, and nothing is written`. `Commands harden unslop polish audit → 2`. `Unknown spec → 2`. `No resolver → 2`. `--impeccable latest → 2`. `A registry file that isn't valid JSON → 2, and err contains the RegistryError message`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/attest.test.ts test/cli/attest.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `token-values.ts`, `attest.ts` and the command, and add the `registerAttest` import and call to `src/cli/program.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/token-values.ts src/check/attest.ts src/cli/commands/attest.ts src/cli/program.ts test/check/attest.test.ts test/cli/attest.test.ts
git commit -m "feat(check): review attestations over the full reviewed context, and izzy-ds attest"
```

### Task 14: Attestation freshness check

**Files:**
- Create: `src/check/attest-check.ts`
- Modify: `src/check/core-checks.ts`
- Test: `test/check/attest-check.test.ts`

**Interfaces:**
- Consumes: Task 13; `getGraph`, `prepareAdapters`, `builtPlatforms`, `selectionOf`; `fingerprintAll` (Task 8, test only).
- Produces:

```ts
export interface AttestationCheckDeps { adapters: () => readonly Adapter[]; resolvers: () => readonly TokenResolver[] }
export function createAttestationCheck(deps: AttestationCheckDeps): CoreCheck;   // name 'attestations', stage 'spec'
export const attestationCheck: CoreCheck;   // createAttestationCheck({ adapters: () => adapters, resolvers: () => tokenResolvers }); the registered item
```

- Registration: `src/check/core-checks.ts` imports `attestationCheck` from `src/check/attest-check.ts` and adds it to the `coreChecks` array literal. `attest-check.ts` reads `adapters` and `tokenResolvers` only inside the closures.
- **Specs needing an attestation:** `status !== 'draft'` and at least one listed platform built here. When none need one, return `[]`.
- **Resolvers:** `resolvers().length !== 1` → one error unit `core:attestations` (`no token resolver registered`).
- **Graph errors:** when `graph.errors` is non-empty, the check returns one error unit `core:attestations` and no per-spec unit, as `attest` exits 2 on them (Task 13). Its detail is `dependency graph errors: ` followed by each error as `<unit>: <detail>`, joined with `; `. A context computed without a closure would differ from the one `attest` records. Under `--platform` or `--core-only`, `runCheck`'s narrowed graph never asked the unselected adapter, so this unit is the only report of that adapter's failure.
- **Selection:** ignored except for its `host`. The context must not depend on `--platform`, so the check calls `prepareAdapters` without `platforms` (ignoring its errors) and gets the full graph entry (Task 5). Under `--platform` or `--core-only` this is the only call an unselected adapter receives: `dependencies()`.
- **Per spec, unit `core:attestation:<Name>`.** Every finding has `scope: 'core'`, `stage: 'spec'`, `file = reviewPath(spec)`, `symbol = Name` and `snippet = current context digest`. Because of that snippet, a baselined finding becomes new once the context changes (§7.6: "CI requires a fresh attestation … whose context changed").
  - No file → `core/attestation-missing`, message `no review attestation; run the review sequence, then izzy-ds attest`.
  - `parseAttestation` fails, `spec` doesn't match the name, `validateCommands` fails for the current platforms, or `p0`/`p1` > 0 → `core/attestation-invalid`, with the message naming the field.
  - The context digest differs → `core/attestation-stale`, message `context changed: ` followed by the first 5 `changedInputs` joined with `, `, then `, +N more` when there are more.
  - Otherwise `pass`.

- [ ] **Step 1: Write the failing tests**

- `a fresh attestation → pass 'core:attestation:Button'`.
- `missing → core/attestation-missing with file '.izzy-ds/reviews/button.json' and the snippet equal to computeContext().digest`.
- `stale after Button.tsx changes → core/attestation-stale, with the message containing 'file:src/components/Button.tsx'`.
- `editing only src/locales/fr.json, or src/locales/en.json in Button's closure, leaves 'core:attestation:Button' pass`.
- `with selection.platforms ['ios'] or [] on a web+ios repo, a fresh attestation for a web+ios Button still passes (the web closure is still resolved)`.
- `with selection.platforms [] on a web+ios repo, every call either stub records is 'dependencies'` (the one exception in Global Constraints).
- `seven changed inputs → the message ends with '+2 more'`.
- `a missing-attestation finding stays baselined while the context is unchanged, and its fingerprintAll id changes after Button.tsx changes`.
- `draft specs, and specs listing only platforms built elsewhere → no unit`.
- `invalid records → core/attestation-invalid naming the field: bad JSON, an unknown key, p1 1, wrong command order, spec 'Card' in button.json`.
- `no resolver → error unit 'core:attestations'`.
- `web dependencies() throwing → one error unit 'core:attestations' whose detail contains 'web:dependencies', and no 'core:attestation:*' unit; the same with selection.platforms ['ios']`.
- `coreChecks contains attestationCheck, named 'attestations'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/check/attest-check.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `createAttestationCheck` and register it**

- [ ] **Step 4: Run the full suite, the type check and the build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/check/attest-check.ts src/check/core-checks.ts test/check/attest-check.test.ts
git commit -m "feat(check): require a fresh review attestation for every shared component"
```
