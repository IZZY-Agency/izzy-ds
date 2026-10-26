# Plan 3 — Install, lifecycle, agent workflow, security and distribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the plan → approve → apply engine, every lifecycle command (`init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust`, `hook`), the agent workflow (AGENTS.md block, skill, per-edit hook, impeccable install), the home artifact, and the distribution routes (npm, `npx skills add`, Claude Code plugin, release workflow).

**Architecture:** All lifecycle code lives in `src/lifecycle/`. A planning command builds `ApplyStep[]` from small pure builders plus each adapter's `installSteps`, runs them through `finalizePlan` (collisions, the ownership table), and writes only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`. Only `applyPlan` touches project files, in a staged, journaled, resumable transaction. Plan 0 (`homeLayout`, `HOME_DIR`, `packageRoot`, `verifiedNativePath`, `trustExecutables`, `PackageManager`), Plan 1 (`generateAll`, `loadTokenSource`, the token kit files) and Plan 2 (`runCheck`, `parseSpec`/`loadSpecs`, the baseline, `attest`) are consumed directly, and the tasks that call `runCheck` run after Plan 2 merges.

**Tech Stack:** Plan 0's stack, plus:
- diff 9.0.0, for unified diffs (bundled types)
- culori 4.0.2 with @types/culori 4.0.1, for colour parsing and distance
- semver 7.8.5 with @types/semver 7.8.0
- cross-spawn 7.0.6 with @types/cross-spawn 6.0.6, to run `run` steps without a shell on every OS. It resolves Windows `.cmd` shims such as `npx.cmd` (README checked on 2026-10-26; tag `v7.0.6` is commit `337ec4c5057b5e271ad452f4443b6c2d60856e0a`).

Globs use `node:path` `matchesGlob` (stable since Node 22.20.0, the engines floor) and `fs.promises.glob`. Home fetches use the git CLI. In CI only, @anthropic-ai/claude-code 2.1.310 runs `claude plugin validate`.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md` (§8, §9–9.6, §12, §13). It builds on `docs/plans/2026-10-26-plan-0-foundations.md`, `…-plan-1-tokens.md` and `…-plan-2-specs-and-check.md`, whose names and types are used here unchanged.

## Global Constraints

- Every Plan 0 Global Constraint applies:
  - exact dependency pins
  - every write through `src/core/safe-fs.ts`, and every delete through `removeFileSafe`
  - repo-relative POSIX paths
  - exit codes `0` ok, `1` blocking findings, `2` error
  - Actions pinned to 40-hex SHAs with `persist-credentials: false`
  - no invented data, with test inputs only in `test/` and labelled
- Plans 0–2 names and types are consumed, never redefined or renamed. Tests reuse Plan 2's `test/support/` (`makeRepo`, `removeRepo`, `writeRepoFile`, `fakeIO`, `stubAdapter`, `testConfig`).
- Each command file exports `<name>Command(opts, io: CommandIO, deps?) → Promise<0 | 1 | 2>` (Plan 2 `src/cli/command-io.ts`) and `register(program)`. `register` uses Plan 2's `exitOverride` pattern, so usage errors exit 2. Dates come from `io.today()`.
- Every writing command (`init`, `adopt`, `sync`, `update`, `migrate`, `remove`) writes only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`, and changes nothing else (spec §9). There are two exceptions:
  - the read-only `adopt` scan writes only `.izzy-ds/adoption-report.md`
  - `adopt --propose` and `init --page` write only under `.izzy-ds/adoption/`

  Only `izzy-ds apply` changes project files.
- An existing file is never overwritten. A collision becomes a marked managed block, a journaled integration edit or a listed conflict (spec §9).
- Commands come only from code. A `run` step must match the allowlist in Task 3. Token, spec and home data never supply commands, hook commands, executable paths or tool arguments (spec §9.6).
- Hooks run only in trusted repos, through the project-installed, pinned `<packageDir>/node_modules/izzy-ds/dist/cli/index.js`, never `npx …@latest`. They run the edit tier only, through `runCheck(…, { readOnly: true })`: never Gradle, Xcode, build plugins or package scripts. They always exit 0 (spec §8, §9.6).
- `izzy-ds trust` records trust only when stdin is a TTY, so an agent can't re-trust a repo by itself.
- Install prompts and the README name the exact version (`npx izzy-ds@0.1.0 init`), never `@latest` (spec §9).
- impeccable is installed, never copied, with `npx impeccable@<compat.tools.impeccable> install -y --providers=<list> --scope=project`. These flags were verified in impeccable 4.7.0's README. The spec's and Plan 0's `install --project` flag does not exist in that release.
- A home artifact is data only. Every file must be a regular blob (git mode `100644`) with one of the extensions `.json`, `.md`, `.css`, `.swift`, `.kt` or `.xml`, and no symlinks, submodules or executable bits. Consumers mirror it in Plan 0's `homeLayout` shape (spec §9.4).
- In a home or `both` repo, `DESIGN.md` and `.impeccable/design.json` are written only by `izzy-ds build`. Build keeps the DESIGN.md prose and the sidecar's `components` and `narrative`, which belong to impeccable. No lifecycle plan step may touch either file.
- In a consumer, `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` at the repo root are generated copies of the home's. They are written only by `sync`, digest-verified and never hand-edited. impeccable's detector and skill look for them at the root. The `.izzy-ds/home/` copies stay for Plan 0's `homeLayout`.
- Generated user-repo workflows are Plan 3's core workflow, which runs `izzy-ds check --core-only`, plus the adapters' `izzy-ds-<platform>.yml` (Plans 4–6), which run `izzy-ds check --platform <p>` (Plan 2 adds both flags). `finalizePlan` refuses any plan that creates a workflow failing these rules (spec §9.6):
  - runs on `pull_request`, never `pull_request_target`
  - `permissions: contents: read`, no secrets and no `id-token`
  - every action pinned by SHA and every container image by digest, with `persist-credentials: false`
  - `timeout-minutes` on every job
- Inside those workflows `CI` is set, so `requires: 'ci-environment'` units must run (Plan 0 `evaluate`). The hook and `doctor` run outside CI and report `evaluation.skippedLocally` as information only.
- git runs with argument arrays, never through a shell, with `-c protocol.allow=never -c protocol.https.allow=always -c protocol.file.allow=always` and `GIT_TERMINAL_PROMPT=0`. A URL or ref that starts with `-` is refused.
- **Package root.** Plan 0's `config.packageDir` (default `.`) is the directory holding `package.json`, the lockfile and `node_modules/izzy-ds`. Lockfile detection, every install, the `devDependencies` edit, the hook entries, the trust snapshot and `pinnedInstallProblem` all work under it. Before a config exists (`init`, `adopt --wire`) it comes from `--package-dir`, default `.`. Adapters never install `izzy-ds` themselves; Plan 3's devDependency step does.
- **Package managers.** npm, pnpm and Yarn are supported, detected by lockfile in `packageDir`: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`. Yarn is Berry when `.yarnrc.yml` exists, else classic. The same detection drives install steps, `update`'s dependency edits and the generated CI templates, and it fills Plan 0's `InstallContext.packageManager` for every adapter's `installSteps`. A plan error is raised for:
  - no lockfile
  - more than one lockfile
  - a Bun lockfile (`bun.lock`, `bun.lockb`). Bun is out of scope for 0.1, and the README says so.
  - Yarn Plug'n'Play: Berry needs `nodeLinker: node-modules` or `pnpm`, because the hook and trust read `<packageDir>/node_modules/izzy-ds`
  - pnpm or Yarn without an exact `packageManager` field (`<name>@<x.y.z>`), because generated CI installs that exact version through Corepack. Corepack ships with Node 24 and is dropped from Node 25 (Node docs), so generated CI pins Node 24.
- **Windows is supported in 0.1.** `run` steps execute through `cross-spawn` with no shell. Plans, journals, manifests and reports keep POSIX paths (Plan 0). This repo's core CI job also runs on `windows-latest`, where it runs only `npx vitest run test/core test/lifecycle test/cli`. `ubuntu-latest` runs the whole suite. The symlink tests under `test/core`, Plan 0's and any other plan's, are skipped on Windows with `it.skipIf(process.platform === 'win32')`, and so is every Plan 3 test that creates symlinks or uses POSIX file modes (Task 3).

## Review Focus

1. **`apply` interrupted at any point** (killed between a write and its journal update), then run again. People expect it to finish, with exactly one managed block per marker and one journal entry. Tests: Task 3.
2. **A file the plan touches is edited after the plan was shown** (someone tweaks AGENTS.md before approving). People expect a "plan is stale, re-run the command" refusal with nothing written. Tests: Task 3.
3. **Managed-block markers that were hand-edited, duplicated or left unbalanced, and CRLF files.** People expect a conflict naming the file, the file left untouched, and CRLF endings kept. Tests: Tasks 1 and 2.
4. **A hostile or broken home**: a symlink, an executable bit, a `.sh` or `.js` file, a `..` path, a tag that moved since pinning, or a URL or ref starting with `-`. People expect `sync` to refuse, name the file, and write nothing. Tests: Task 9.
5. **Executables or the package changed after trust** (a PR swaps the detekt JAR or bumps `izzy-ds` in the lockfile), or `trust` run by an agent without a TTY. People expect the hook to be suspended with a note on how to re-trust, and `trust` to refuse. Tests: Tasks 17 and 21.

## Order of work

- **Before Task 1:** Plan 2 Task 4 must have merged, for `test/support/` and `CommandIO`.
- **Stream A, the engine:** Task 1 → 2 → 3.
- **Stream B, wiring pieces:** Tasks 5 and 7 after Task 1, in parallel; Task 7 also needs Plan 2 Tasks 1–2. Tasks 4 and 6 after Task 3: both use `PM_COMMANDS`, and Task 6 also adds the workflow gate to `finalizePlan`.
- **Stream C, home:** Task 8 needs Plan 1 Tasks 3 and 9 and Plan 2 Task 2. Then Task 9, after Tasks 3, 7 and 8.
- **Stream D, adoption data:** Tasks 10 and 11, from the start. Task 11 also needs Plan 1 Tasks 1, 2, 3, 6, 11 and 12.
- **Commands:** Task 12 `init`, after Tasks 3–9 and 11, Plan 1 Task 3, and Plan 2 Task 1's templates. Then Task 13 `adopt`, after Tasks 10–12 and Plan 2 Task 8. Then Tasks 14, 15 and 16 in parallel.
- **Trust and distribution:** Task 17 `trust`, after Task 2. Task 18, the skill, after Tasks 13, 16 and 17 and after Plans 1–2 have merged, because its test resolves `build`, `check` and `attest`. Task 19, the plugin, after Task 5. Task 20, release and README, after Tasks 12 and 17.
- **After Plan 2 merges:** Task 21, the hook (also after Task 17), Task 22 `doctor` (also after Tasks 14 and 17), and Task 23, the baseline and raising levels (after Task 22).
- **What other plans import from this one:** Plans 4, 5 and 6 import `ciInstallSteps` from `src/lifecycle/ci/workflow.ts` once **Task 6** has merged, and `PM_COMMANDS` from `src/lifecycle/plan/run.ts` once Task 3 has merged. Their trust resolvers go into Plan 0's `trustExecutables`, not into this plan.
- **Shared files** get one line per task, so expect trivial rebases:
  - `src/cli/program.ts`: one `register` line per command task
  - `src/build/generators.ts`: Tasks 7 and 8
  - `src/check/core-checks.ts`: Tasks 8 and 17
  - `package.json`: Tasks 1, 3, 11 and 14
  - `.github/workflows/ci.yml`: Tasks 3 (Windows matrix) and 19 (plugin job)
  - `.github/workflows/release.yml`: created by Task 20. Plans 5 and 6 each add one `native-<platform>` job and its id in `publish.needs`, nothing else.

---

### Task 1: Plan model, managed blocks and the readable diff

**Files:**
- Create: `src/lifecycle/json.ts`, `src/lifecycle/plan/types.ts`, `src/lifecycle/plan/blocks.ts`, `src/lifecycle/plan/platform-patch.ts`, `src/lifecycle/plan/diff.ts`, `src/lifecycle/plan/plan-file.ts`
- Create: `test/lifecycle/helpers/tree.ts`, a test helper: `readTree(root): Promise<Record<string, string>>`, every file's text keyed by repo path
- Modify: `package.json` (dependency `diff` 9.0.0)
- Test: `test/lifecycle/blocks.test.ts`, `test/lifecycle/plan-file.test.ts`

**Interfaces:**
- Consumes: `PlanStep`, `Owner`, `Platform`, `PackageManager` (Plan 0 `seams.ts`, `types.ts`); `writeFileSafe`, `readTextSafe`, `sha256` (Plan 0 `safe-fs.ts`); `testConfig` (Plan 2 `test/support/`, tests only).
- Produces:

```ts
// json.ts
export function prettyJson(value: unknown): string;   // keys sorted by code point recursively, 2-space indent, trailing '\n'
                                                       // (Plan 2's canonicalJson is the compact form; this is the indented one)

// plan/types.ts
export type LifecycleCommand = 'init' | 'adopt' | 'sync' | 'update' | 'migrate' | 'remove';
export type AgentId = 'claude-code' | 'codex' | 'cursor';
export type Reversal =
  | { kind: 'json-unset'; pointer: string[]; value: unknown }   // remove the key at pointer if it still deep-equals value
  | { kind: 'json-hook-strip'; marker: string };              // remove hook entries whose command contains marker
export type ApplyStep =
  | (PlanStep & { reverse?: Reversal })                       // every Plan 0 kind, set-platform-config included; 'integrate' with before '' = "file absent";
                                                              // a kit create's Plan 0 `source` is recorded in the manifest
  | { kind: 'delete'; path: string; digest: string; description: string };  // digest = expected current content
export interface Conflict { path: string; reason: string }
export interface HookListing {
  agent: AgentId; owner: 'izzy-ds' | 'impeccable'; file: string;
  event: string; matcher: string | null; command: string; timeout: number;
}
export interface Plan {
  version: 1; command: LifecycleCommand; phase: string; kitVersion: string; createdAt: string;
  packageManager: PackageManager | null;   // Plan 0's type, detected at plan time (Task 4); run steps are checked against it
  packageDir: string;                      // config.packageDir, or --package-dir before a config exists; default '.'
  steps: ApplyStep[]; conflicts: Conflict[]; hooks: HookListing[];
  notes: string[];                         // shown with the diff
  next: string[];                          // printed after a successful apply
  base: Record<string, string | null>;     // path → sha256 at plan time; null = absent
  digest: string;                          // sha256 of prettyJson(plan without digest)
}
export type PlanDraft = Pick<Plan, 'command' | 'phase'> & Partial<Pick<Plan, 'packageManager' | 'packageDir' | 'steps' | 'conflicts' | 'hooks' | 'notes' | 'next'>>;
export class PlanError extends Error { readonly code: 'missing' | 'invalid' | 'tampered' | 'stale' | 'pending' }
export const PLAN_PATH = '.izzy-ds/plan.json';
export const PLAN_DIFF_PATH = '.izzy-ds/plan.diff';

// plan/blocks.ts
export interface CommentStyle { open: string; close: string }
export function commentStyleFor(path: string): CommentStyle | null;
export class BlockError extends Error { readonly path: string }
export interface FoundBlock { start: number; end: number; content: string }   // content between marker lines, LF-normalised
export function findBlock(text: string, path: string, marker: string): FoundBlock | null;  // throws BlockError
export function upsertBlock(text: string, path: string, marker: string, block: string): string;  // block '' removes it
export function blockDigest(content: string): string;   // sha256 of the LF-normalised content

// plan/platform-patch.ts
export class PlatformPatchError extends Error { readonly platform: Platform }
export function mergePlatformPatch(configText: string, platform: Platform, patch: Extract<PlanStep, { kind: 'set-platform-config' }>['patch']): string;
  // replaces each patched key of platforms.<platform> (keys left out keep their value); throws when that platform isn't configured;
  // output is JSON.stringify(x, null, 2) + '\n'

// plan/plan-file.ts
export function planDigest(plan: Omit<Plan, 'digest'>): string;
export async function writePlan(root: string, plan: Plan): Promise<void>;   // writes plan.json and plan.diff
export async function readPlan(root: string): Promise<Plan>;               // throws PlanError

// plan/diff.ts
export async function renderPlanDiff(root: string, plan: Plan): Promise<string>;
```

- Marker lines are `<open>izzy-ds:begin <marker><close>` and `<open>izzy-ds:end <marker><close>`, and markers match `^[a-z][a-z0-9-]*$`. Comment styles:
  - `.md`: `<!-- ` and ` -->`
  - `.yml`, `.yaml`, `.toml`, `.gitignore`, `CODEOWNERS` and `.properties`: `# `
  - `.swift`, `.kt`, `.kts` and `.gradle`: `// `
  - `.json` and everything else: `null`, and `upsertBlock` throws `BlockError`.

- [ ] **Step 1: Write the failing tests**

`blocks.test.ts`:
- `commentStyleFor` returns each style above for `AGENTS.md`, `.gitignore`, `.github/CODEOWNERS`, `.swiftlint.yml`, `detekt.yml`, `build.gradle.kts` and `Button.swift`. It returns `null` for `.codex/hooks.json`.
- `upsertBlock('', 'AGENTS.md', 'izzy-ds', 'x')` returns exactly `'<!-- izzy-ds:begin izzy-ds -->\nx\n<!-- izzy-ds:end izzy-ds -->\n'`.
- Upserting into `'# Team\n\nOwn text\n'` keeps the original text byte for byte, with exactly one blank line before the block.
- Upserting a new block replaces only the lines between the markers.
- Upserting the same block twice gives an identical string.
- Upserting `''` returns the text without the block and without the blank line the insert added.
- A CRLF file keeps `\r\n` on every inserted line and gains no lone `\n` (Review Focus 3).
- Each of these throws a `BlockError` whose `.path` is `'AGENTS.md'`: two begin markers, a begin with no end, an end before the begin, a block containing its own end-marker line, and the marker `Bad Marker`.

`plan-file.test.ts`:
- `mergePlatformPatch` on a `testConfig()` text with `web` configured, given `{ translations: ['src/i18n/*.json'], options: { tailwind: false } }`, changes only those two keys of `platforms.web`. A patch for `ios`, which isn't configured, throws `PlatformPatchError`.
- `prettyJson({ b: 1, a: { d: 2, c: 3 } })` equals `'{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n'`.
- `planDigest` is equal for two plans whose keys are in a different order.
- A plan round-trips deep-equal through `writePlan` then `readPlan`.
- `readPlan` throws:
  - code `'missing'` when there is no file
  - `'invalid'` on bad JSON or an unknown step `kind`
  - `'tampered'` after one step's `contents` is edited in `plan.json`
- `renderPlanDiff` shows:
  - `--- /dev/null` and `+++ b/<path>` for a `create` on an absent path
  - `-` and `+` lines for an `integrate`
  - `--- a/<path>` and `+++ /dev/null` for a `delete`
  - `$ npm install` for a `run`
  - the host file's full before and after for a `managed-block`
  - the before and after of `.izzy-ds/config.json` for a `set-platform-config` (Plan 0's step kind), computed with `mergePlatformPatch`
  - a `## Hooks this plan installs` section listing every `HookListing.command` verbatim
  - a `## Conflicts (not applied)` section of `path: reason` lines

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/blocks.test.ts test/lifecycle/plan-file.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

- `renderPlanDiff` uses jsdiff's `createTwoFilesPatch(oldName, newName, oldStr, newStr)`, with names `a/<path>` and `b/<path>`, and `/dev/null` for an absent side. The signature was checked in Context7 `/kpdecker/jsdiff`.
- `readPlan` validates with a zod `strictObject` schema, then recomputes `planDigest`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/blocks.test.ts test/lifecycle/plan-file.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/json.ts src/lifecycle/plan test/lifecycle package.json package-lock.json
git commit -m "feat(lifecycle): add plan model, managed blocks and plan diff"
```

### Task 2: Ownership classes, kit manifest, journal and plan finalisation

**Files:**
- Create: `src/lifecycle/plan/manifest.ts`, `src/lifecycle/plan/journal.ts`, `src/lifecycle/plan/ownership.ts`, `src/lifecycle/plan/finalize.ts`
- Test: `test/lifecycle/ownership.test.ts`, `test/lifecycle/finalize.test.ts`

**Interfaces:**
- Consumes: Task 1; `loadConfig` (Plan 0 Task 4); `loadRegistry` (Plan 0 Task 7).
- Produces:

```ts
// manifest.ts
export const MANIFEST_PATH = '.izzy-ds/manifest.json';
export interface KitManifest {
  version: 1; kit: string;                                            // izzy-ds version that last applied
  files: Record<string, { digest: string; source: string | null }>;   // kit-managed files; source = the create step's Plan 0 `source`
                                                                      // (package-relative origin), null when the step had none
  blocks: Record<string, string>;                                     // blockKey → blockDigest
}
export function blockKey(path: string, marker: string): string;      // '<path>#<marker>'
export async function loadManifest(root: string): Promise<KitManifest>;   // absent → { version: 1, kit: '', files: {}, blocks: {} }
export async function saveManifest(root: string, m: KitManifest): Promise<void>;

// journal.ts
export const JOURNAL_PATH = '.izzy-ds/journal.json';
export interface JournalEdit { path: string; before: string; after: string; description: string; reverse?: Reversal }
export interface JournalEntry {
  id: string;                         // the plan digest
  command: LifecycleCommand; phase: string; appliedAt: string; kitVersion: string;
  edits: JournalEdit[]; runs: string[][];
  created: { path: string; digest: string }[]; deleted: { path: string; digest: string }[];
}
export interface PendingTransaction { id: string; startedAt: string; done: number[]; backups: Record<string, string | null> }
export interface Journal { version: 1; entries: JournalEntry[]; pending: PendingTransaction | null }
export async function loadJournal(root: string): Promise<Journal>;   // absent → { version: 1, entries: [], pending: null }
export async function saveJournal(root: string, j: Journal): Promise<void>;

// ownership.ts
export type PathClass = Owner | 'state' | 'build-only';
export interface Ownership { classify(path: string): PathClass }
export async function loadOwnership(root: string, configText?: string): Promise<Ownership>;   // configText: the virtual config, when the plan creates or changes it
export class OwnershipError extends Error { readonly path: string; readonly command: LifecycleCommand; readonly rule: string }
export function assertAllowed(command: LifecycleCommand, step: ApplyStep, own: Ownership, journal: Journal): void;
export const DEPENDENCY_MANIFESTS: readonly string[];   // ['package.json', 'gradle/libs.versions.toml']; 'package.json' is matched at '<config.packageDir>/package.json'
export const HOOK_HOSTS: readonly string[];             // ['.claude/settings.json', '.codex/hooks.json']
export const SCHEMA_BEARING: readonly string[];         // ['.izzy-ds/config.json', 'specs/**/*.md']

// finalize.ts
export async function finalizePlan(root: string, draft: PlanDraft): Promise<Plan>;
```

- **Classification** (spec §9.3). Paths are checked in this order with `path.posix.matchesGlob`:
  1. `state`: `.izzy-ds/plan.json`, `.izzy-ds/plan.diff`, `.izzy-ds/journal.json`, `.izzy-ds/manifest.json`, `.izzy-ds/staging/**`, `**/.izzy-ds/cache/**`, `.izzy-ds/adoption/**` and `.izzy-ds/adoption-report.md`.
  2. Depending on `config.role`. `finalizePlan` builds the ownership from the virtual tree's config, so a plan that creates a consumer config classifies the root copies as generated. With no config at all, the role is treated as `both`:
     - In a consumer, `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` are `generated`. They are the home's root copies, and only `sync` writes them.
     - In home or both, `DESIGN.md` and `.impeccable/design.json` are `build-only`. Only `izzy-ds build` writes them (Plan 1), because they mix generated parts with the project-owned DESIGN.md prose and the impeccable-owned sidecar `components` and `narrative`.
  3. `kit`: every path in `manifest.files`, plus `.izzy-ds/ios/**`, `.izzy-ds/android/**`, `**/.izzy-ds/web/**` (Plan 4's kit dir, under `config.packageDir`), `.izzy-ds/templates/**`, `.github/workflows/izzy-ds*.yml`, `.claude/skills/izzy-ds/**`, `.agents/skills/izzy-ds/**` and `.cursor/skills/izzy-ds/**`.
  4. `generated`: `dist/**`, `specs/index.md`, `.izzy-ds/home/**`, every `config.platforms[p].generated` glob, and every `registry.generated[p]` path when `dist/registry.json` exists.
  5. `project`: everything else. A managed block follows the block rule below, not its host file's class.
  - For a `create`, the class is the step's declared `owner`, so an adapter's new kit file at an unlisted path, such as Plan 4's states route, counts as kit. If the path already classifies as `state`, `build-only`, `generated` or `kit` and that differs from the declared owner, the step is refused.
- **The mutation table, as rules** (spec §9.3). Any step on a `state` or `build-only` path is refused for every command.

| Step | Allowed for |
|---|---|
| `create` on a project path | `init`, `adopt` |
| `create` on a generated path | `init`, `adopt`; `sync` only under `.izzy-ds/home/` and for a consumer's three root copies |
| `create` on a kit path | `init`, `adopt`, `update` |
| `integrate` on a project path | `init` and `adopt`: any path. `sync`: only `.izzy-ds/config.json`, and only when before and after parse to objects that differ only in `home`. `update`: `DEPENDENCY_MANIFESTS`, or `HOOK_HOSTS` when the two sides differ only in entries containing `IZZY_HOOK_MARKER` (Task 5). `migrate`: `SCHEMA_BEARING`. `remove`: the exact inverse of a journal edit, or that edit's `reverse` applied to `before` |
| `set-platform-config` | `init`, `adopt` |
| `managed-block` | `init`, `adopt`, `update`; `sync` only with marker `izzy-ds` on a CODEOWNERS path; `remove` only with block `''` |
| `delete` | kit: `update`, `remove`. generated: `sync` under `.izzy-ds/home/`. project: never |
| `run` | `init`, `adopt`, `update`, `remove`; `migrate` only `['izzy-ds','build']` |

- **Finalisation.** Steps are checked in order against a virtual tree: the disk, overlaid with the steps kept so far. A step on a file that an earlier step creates sees the planned content. The first matching rule wins:
  - `create`: if the path is absent, keep it. If the file is identical, drop the step.
    - If the file is kit-owned and its current digest equals `manifest.files[path].digest`, keep it as a replacement.
    - If the file is under `.izzy-ds/home/**` and the command is `sync`, keep it.
    - If the file is a consumer root copy, the command is `sync`, and its content equals `.izzy-ds/home/<path>` on disk (the previous sync, not the virtual tree), keep it.
    - Otherwise it is a conflict, `exists and differs; not overwritten`. For a consumer root copy the reason is instead `a project file is in the way of the home's copy; move its content into the home`. This is the collision Plans 4–6 expect.
  - `set-platform-config`: `mergePlatformPatch` on the virtual `.izzy-ds/config.json`. An unconfigured platform is a conflict. An unchanged result drops the step.
  - `integrate`: if the current content isn't `before`, it is a conflict: `changed since it was computed`. If `before === after`, drop the step.
  - `managed-block`: markers that throw `BlockError` are a conflict. An existing block whose digest differs from a known `manifest.blocks[key]` is a conflict: `edited by hand`. An unchanged block is dropped.
  - `delete`: if the file is absent, drop the step. If its digest differs, it is a conflict: `modified since izzy-ds wrote it`.
- Every kept step then goes through `assertAllowed`. `base` records the sha256 (or `null`) of every path a kept file step touches.
- If `journal.pending` is set, `finalizePlan` throws `PlanError('pending')`: ``an interrupted apply is pending; run `izzy-ds apply` to finish it or `izzy-ds apply --rollback` ``.

- [ ] **Step 1: Write the failing tests**

`ownership.test.ts`:
- One classification case for each class, including a `config.platforms.ios.generated` match and a manifest-listed file.
- A kit `create` at `src/pages/[locale]/izzy-ds/states/[component]/[state].astro` is allowed for `init`. A `create` declared `project` on a path under `dist/` is refused.
- One allowed and one refused case for every row of the table. The refusal message names the command, the step kind, the path and the rule.
- A `sync` integrate on config.json that changes `home` and `prefix` is refused with rule `sync-home-only`.
- An `update` integrate that adds a non-izzy-ds hook to `.claude/settings.json` is refused.
- Every command is refused on `.izzy-ds/journal.json`, and in a `both` repo on `DESIGN.md` and `.impeccable/design.json`. In a consumer, `DESIGN.md` is generated, so `sync` and the consumer setup of `init` may create it, and `update` may not.
- `set-platform-config` is allowed for `init` and refused for `update`.

`finalize.test.ts` (on `makeRepo`):
- A `create` on an absent path is kept, an identical one is dropped, and a differing one becomes a conflict while the file stays byte-identical.
- A kit `create` over an unchanged kit file (its digest matches the manifest) is kept. Over a modified one it becomes the conflict `modified locally`.
- An `integrate` whose `before` isn't the current content becomes a conflict.
- A `managed-block` over a hand-edited block, and one over unbalanced markers, each become a conflict, and neither throws (Review Focus 3).
- `base` records sha256 or `null` for every touched path.
- A `create` of `.izzy-ds/config.json` followed by a `set-platform-config` for `web` finalises against the planned contents, not the disk.
- In a consumer whose root `DESIGN.md` was hand-written, a `sync` `create` of it becomes the `in the way` conflict. When the file equals `.izzy-ds/home/DESIGN.md`, the step is kept.
- A pending journal transaction makes it throw `PlanError` code `'pending'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/ownership.test.ts test/lifecycle/finalize.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the four modules**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/plan test/lifecycle
git commit -m "feat(lifecycle): enforce ownership classes and finalise plans"
```

### Task 3: The apply engine and `izzy-ds apply`

**Files:**
- Create: `src/lifecycle/package.ts`, `src/lifecycle/plan/run.ts`, `src/lifecycle/plan/apply.ts`, `src/cli/commands/apply.ts`
- Modify: `src/cli/program.ts` (one `register` line), `package.json` (`cross-spawn` 7.0.6; dev `@types/cross-spawn` 6.0.6), `.github/workflows/ci.yml` (the `node` job gets the Windows matrix below)
- Test: `test/lifecycle/apply.test.ts`, `test/lifecycle/run.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `Compat`, `loadCompat`, `adapters`, `parseConfig`, `PackageManager` (Plan 0); `removeFileSafe` (Plan 0 Task 5); `packageRoot` (Plan 0 `src/core/package-root.ts`).
- Produces (Plans 4–6 import `PM_COMMANDS` and `PmCommands` from `src/lifecycle/plan/run.ts`):

```ts
// package.ts
export function kitVersion(): string;     // the version in <packageRoot()>/package.json (Plan 0's packageRoot)

// plan/run.ts
export type CommandRunner = (argv: string[], opts: { cwd: string }) => Promise<{ code: number; stderr: string }>;
export interface PmCommands {
  install: string[];        // after a package.json edit
  frozen: string[];         // CI install from the lockfile
  addDevExact: string[];    // exact-version dev install (Plan 4's tool install)
  dirFlag: '--prefix' | '--dir' | '--cwd';   // always placed right after the binary
}
export const PM_COMMANDS: Readonly<Record<PackageManager, PmCommands>>;
//                install            frozen                                 addDevExact                                    dirFlag
// npm            ['npm','install']  ['npm','ci']                           ['npm','install','--save-dev','--save-exact']  '--prefix'
// pnpm           ['pnpm','install'] ['pnpm','install','--frozen-lockfile'] ['pnpm','add','--save-dev','--save-exact']    '--dir'
// yarn-classic   ['yarn','install'] ['yarn','install','--frozen-lockfile'] ['yarn','add','--dev','--exact']               '--cwd'
// yarn-berry     ['yarn','install'] ['yarn','install','--immutable']       ['yarn','add','--dev','--exact']               '--cwd'
export function assertRunAllowed(argv: string[], compat: Compat, pm: PackageManager | null, packageDir: string): void;   // throws OwnershipError with rule 'run-allowlist'
export const defaultRunner: CommandRunner;

// plan/apply.ts
export const STAGING_DIR = '.izzy-ds/staging';
export interface ApplyOptions { runner?: CommandRunner; now?: () => Date }
export interface ApplyResult {
  status: 'applied' | 'already-applied' | 'nothing-to-apply';
  applied: number; conflicts: Conflict[]; ran: string[][]; next: string[];
}
export class ApplyError extends Error { readonly stepIndex: number | null; readonly restored: string[]; readonly ran: string[][] }
export async function applyPlan(root: string, opts?: ApplyOptions): Promise<ApplyResult>;
export async function beginTransaction(root: string, plan: Plan): Promise<void>;   // exported for crash tests
export async function applyStepAt(root: string, plan: Plan, index: number, opts?: ApplyOptions): Promise<void>;
export async function rollbackPending(root: string): Promise<string[]>;             // the restored paths
```

- **The run allowlist.** Anything else is refused. Every element must match `^[A-Za-z0-9@._/:=,+-]+$`, so no argument can carry shell syntax, even where cross-spawn routes a Windows `.cmd` shim through `cmd.exe` with its own escaping.
  - **The dir pair.** In the two package-manager forms below, `(<dirFlag>, <packageDir>)` comes right after the binary (Yarn Berry accepts `--cwd` only as the very first argument, per `BaseCommand.ts` in yarnpkg/berry). It is required when the plan's `packageDir` isn't `.` and must equal it. When `packageDir` is `.`, it is optional and its dir must be `.`.
  - `[<pm binary>, (<dirFlag>, <packageDir>)?, …PM_COMMANDS[pm].install.slice(1)]` for the plan's package manager: Task 4's `installStep`.
  - `[<pm binary>, (<dirFlag>, <packageDir>)?, …PM_COMMANDS[pm].addDevExact.slice(1), …specs]`: Plan 4's tool install.
    - Every spec is `<name>@<version>`, where `<version>` equals `compat.tools[name]`. `izzy-ds` isn't a compat tool, so an adapter step that adds it is refused; Task 4's devDependency step is the only way izzy-ds is installed.
    - The binary must be the plan's `packageManager`, so a `pnpm` step in an npm repo is refused.
  - `['izzy-ds', 'build']`, and `['izzy-ds', 'tools', 'fetch', <platform>, ('--root', <relative dir>)?, ('--all')?]`. The second is Plan 6's step, which downloads into a per-user cache after checking size and SHA-256. `check` never downloads.
  - `['swift', 'package', '--package-path', <dir>, 'resolve']`: Plan 5's iOS tools-package resolve. `<dir>` is a relative POSIX path strictly under `.izzy-ds/ios/` (for example `.izzy-ds/ios/tools`), with no empty, `.` or `..` segment, and `resolveInside` must keep it inside the root.
  - `['npx', 'impeccable@<compat.tools.impeccable>', 'install', '-y', '--providers=<p>', '--scope=project']`, where `<p>` is a comma list of distinct values from `claude`, `codex` and `cursor`. `npx` ships with Node whatever the package manager.
- **`set-platform-config` at apply time:**
  1. Apply `mergePlatformPatch` to the current config text.
  2. Parse the result with Plan 0 `parseConfig`.
  3. Validate `platforms.<p>.options` with the `optionsSchema` of `p`'s adapter in Plan 0's `adapters` array. A missing adapter or an invalid option throws `ApplyError` naming the field.
  4. Journal it like any edit to the file: `{ path: '.izzy-ds/config.json', before, after }`.
- **`defaultRunner`** spawns through `cross-spawn` with no `shell` option, inheriting stdout and piping stderr. It runs `izzy-ds` as `process.execPath <packageRoot()>/dist/cli/index.js …` (Plan 0's `packageRoot`), never through PATH or npx. Paths are converted with `path.join` for the OS at spawn time only, and everything stored stays POSIX.
- **This repo's CI on Windows.** The `node` job in `.github/workflows/ci.yml` gets `runs-on: ${{ matrix.os }}` and `strategy.matrix.include` of `{ os: ubuntu-latest, test: 'npm test' }` and `{ os: windows-latest, test: 'npx vitest run test/core test/lifecycle test/cli' }`. Its test step runs `${{ matrix.test }}`; typecheck and build run on both. The Windows leg does run `test/core`, so Plan 0's symlink tests in `test/core/safe-fs.test.ts`, and any other plan's symlink test there, are skipped on it with `it.skipIf(process.platform === 'win32')`. Plan 3's own tests follow the same rule (after Step 4). Plans 4 and 5's POSIX-signal tests sit under `test/adapters`, which the Windows leg doesn't run.

- [ ] **Step 1: Write the failing tests**

`run.test.ts`:
- `PM_COMMANDS` deep-equals the table above.
- Each allowlist form passes for its package manager and `packageDir`. Examples:
  - `['npm','install']` with `pm: 'npm'` and `packageDir: '.'`, and `['npm','--prefix','web','install']` with `packageDir: 'web'`
  - `['npm','--prefix','site','install','--save-dev','--save-exact','stylelint@17.16.0']` with `pm: 'npm'` and `packageDir: 'site'`
  - `['pnpm','--dir','site','add','--save-dev','--save-exact','stylelint@17.16.0']` with `pm: 'pnpm'` and `packageDir: 'site'`
  - `['yarn','--cwd','site','add','--dev','--exact','stylelint@17.16.0']` with `pm: 'yarn-berry'` and `packageDir: 'site'`
  - `['izzy-ds','tools','fetch','android','--all']`
  - `['swift','package','--package-path','.izzy-ds/ios/tools','resolve']`
- Each of these is refused:
  - `impeccable@4.6.0` while compat says 4.7.0
  - `['sh','-c','x']`
  - `['npm','install','--foo']`
  - `stylelint@^17.16.0`
  - `--prefix ../x`
  - the npm add form with `izzy-ds@<compat.izzyDs>`, which adapters no longer install
  - the npm add form with `--prefix site` while `packageDir` is `web`, and with no dir pair while `packageDir` is `web`
  - the pnpm form with `pm: 'npm'`
  - `['izzy-ds','tools','fetch','android','--root','../x']`
  - the swift resolve with `--package-path` `../x`, `Sources/tools`, `.izzy-ds/ios`, or `.izzy-ds/ios/../../x`
  - an argument containing `&` or a space
  - `--providers=claude,claude`

`apply.test.ts` builds plans with `finalizePlan` in temp repos and uses a fake runner:
- `applies every step kind in order`. Afterwards:
  - the journal has one entry whose `edits` equal the integrate steps (including `reverse`), plus matching `runs`, `created` and `deleted`
  - `manifest.files` holds the digest and `source` of every kit `create`, and `manifest.blocks` holds every managed block
  - `plan.json`, `plan.diff` and the staging dir are gone
- A second `applyPlan` returns `'nothing-to-apply'`. Re-writing the same plan and applying it returns `'already-applied'`, with the tree and the journal length unchanged.
- `refuses a stale plan` (Review Focus 2). Edit a touched file after `writePlan`. `applyPlan` throws `PlanError` `'stale'` naming the file, and `readTree` is unchanged apart from that edit.
- `refuses a plan made by another izzy-ds version` (`kitVersion` `0.0.1` against `0.0.0`). The message names both versions.
- `rolls back on failure`. The runner returns `code: 1` at step 3:
  - `ApplyError.stepIndex` is `2`
  - steps 1–2's files are restored byte-identical, and the files they created are removed
  - `journal.pending` is `null`
  - `ran` lists the commands that ran
- `resumes after a crash` (Review Focus 1). Call `beginTransaction`, `applyStepAt(0)` and `applyStepAt(1)` without recording step 1 as done, which simulates a kill between the write and the journal save. After `applyPlan`, `AGENTS.md` holds exactly one `izzy-ds:begin izzy-ds` line, and the journal has one entry.
- `rollbackPending` restores the backups and clears `pending`.
- A `set-platform-config` for `web`, with `stubAdapter('web')` registered, merges into config.json and is journaled. Options `{ "x": 1 }`, which the stub's strict schema rejects, throw `ApplyError` naming `platforms.web.options`, and config.json is unchanged.
- `defaultRunner` runs `['npx','--version']` and `['izzy-ds','build']` (the latter against a stub CLI entry), both with exit code 0. This test runs on the `windows-latest` CI leg too, where `npx` resolves to `npx.cmd`.
- `applyCommand` with `fakeIO` prints the `next` lines and returns 0. It returns 2 for a stale plan, and 0 with `--rollback`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/apply.test.ts test/lifecycle/run.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `applyPlan`**

1. `readPlan`.
   - If `plan.kitVersion !== kitVersion()`, throw `PlanError('invalid')`.
   - If a journal entry has `id === plan.digest`, return `'already-applied'`.
   - If a pending transaction has a different id, throw `PlanError('pending')`.
2. Re-run `assertAllowed` and `assertRunAllowed` (with `plan.packageManager` and `plan.packageDir`) on every step, as defence in depth.
3. Check `base`. Without a pending transaction, every current digest must equal `base`, else throw `PlanError('stale')`. When resuming, a path that differs from `base` must equal its own step's result.
4. `beginTransaction` copies every touched existing file to `STAGING_DIR/<digest>/`, and records each copy (or `null` for an absent file) in `pending.backups`.
5. For each step not in `pending.done`, run `applyStepAt`, then save `done`.
   - A file step whose target already holds its result counts as done.
   - `run` steps re-run on resume, which is safe because only idempotent installs are allowed.
   - An `integrate` with `after === ''` removes the file through `removeFileSafe`.
6. On error, restore the backups for the file steps already done, clear `pending`, and throw `ApplyError`.
7. On success, in this order: update the manifest, append the journal entry, clear `pending`, then delete staging, `plan.json` and `plan.diff`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx vitest run test/repo/hygiene.test.ts && npx tsc --noEmit`
Expected: PASS. Plan 0's hygiene test still passes with the matrix, and the parsed `ci.yml` `node` job lists exactly the two `matrix.include` entries above.

Every Plan 3 test that creates real symlinks or depends on POSIX file modes uses `it.skipIf(process.platform === 'win32')`, the same rule as Plan 0's symlink tests under `test/core`. Where one exists, it builds the same case for Windows another way (Task 9 uses git index entries). Today these are Task 17's pnpm-layout and trust-file-mode cases and Task 20's unpack loop.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli test/lifecycle package.json package-lock.json .github/workflows/ci.yml
git commit -m "feat(lifecycle): staged, journaled, resumable apply"
```

### Task 4: Detection (agents, platforms, package manager), the devDependency, impeccable install and the `.gitignore` block

**Files:**
- Create: `src/lifecycle/detect.ts`, `src/lifecycle/impeccable.ts`, `src/lifecycle/wire/deps.ts`, `src/lifecycle/wire/gitignore.ts`
- Test: `test/lifecycle/wire-basics.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `PM_COMMANDS` (Task 3); `Adapter`, `adapters`, `PackageManager` (Plan 0); `loadCompat`.
- Produces:

```ts
// detect.ts — read-only
export async function detectAgents(root: string): Promise<AgentId[]>;   // [] when none is found
export async function detectPlatforms(root: string, adapters: readonly Adapter[]): Promise<Platform[]>;
export class PackageManagerError extends Error {}
export interface PackageManagerInfo { pm: PackageManager; lockfile: string; packageManagerField: string | null }   // lockfile repo-relative
export async function detectPackageManager(root: string, packageDir?: string): Promise<PackageManagerInfo>;   // packageDir default '.'; throws PackageManagerError

// impeccable.ts
export interface ImpeccableRelease {
  version: string; source: string;                    // where the hook table was read from, and when
  providers: Record<AgentId, 'claude' | 'codex' | 'cursor'>;
  hooks: Record<AgentId, Omit<HookListing, 'agent' | 'owner'>[]>;
}
export const IMPECCABLE_RELEASES: Record<string, ImpeccableRelease>;
export function impeccableInstall(compat: Compat, agents: AgentId[]): { step: ApplyStep; hooks: HookListing[] };
export async function installedImpeccableVersion(root: string): Promise<string | null>;   // frontmatter `version` of the installed SKILL.md

// wire/deps.ts
export function devDependencyStep(pkgJson: string, version: string, packageDir?: string): ApplyStep | Conflict;   // integrate on '<packageDir>/package.json'
export function installStep(pm: PackageManager, packageDir?: string): ApplyStep;
  // { kind: 'run', command, description: 'Install the pinned dev dependencies' }; command is PM_COMMANDS[pm].install when packageDir is '.',
  // else [binary, PM_COMMANDS[pm].dirFlag, packageDir, …install.slice(1)]

// wire/gitignore.ts
export const STATE_IGNORE_MARKER = 'izzy-ds-state';
export function gitignoreStep(): ApplyStep;   // managed-block on .gitignore
```

- Agents are detected by:
  - `claude-code`: `.claude/` or `CLAUDE.md`
  - `codex`: `.codex/` or `AGENTS.md`
  - `cursor`: `.cursor/`
- **`detectPackageManager`** reads only `<root>/<packageDir>`:
  - `package-lock.json` → `npm`, `pnpm-lock.yaml` → `pnpm`, `yarn.lock` → `yarn-berry` when `.yarnrc.yml` exists, else `yarn-classic`.
  - Every planning command calls it first, so it is also the gate on `packageDir` itself: the hook entries (Task 5) and the CI workflow (Task 6) put `packageDir` into command text, so it must be `.` or `/`-joined segments matching `^[A-Za-z0-9._-]+$`, none of them `.` or `..`.
  - It throws `PackageManagerError` with the message shown for each case:
    - an unsafe `packageDir`: `packageDir <dir> must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`
    - no lockfile: `no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)`
    - two or more lockfiles: `several lockfiles found (<names>); keep the one your team uses`
    - `bun.lock` or `bun.lockb`: `Bun isn't supported in izzy-ds 0.1`
    - Berry whose `.yarnrc.yml` `nodeLinker` is absent or `pnp`, Plug'n'Play being Berry's default: `Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml`. Both linkers create `node_modules/izzy-ds` (Yarn docs, Context7 `/yarnpkg/berry`).
    - pnpm or Yarn whose `package.json` has no `packageManager` matching `^(pnpm|yarn)@\d+\.\d+\.\d+(\+sha\d+\.[0-9a-f]+)?$`: `add "packageManager": "<pm>@<exact version>" to package.json so CI installs that exact version through Corepack`
- Verified commands:
  - pnpm: `pnpm install --frozen-lockfile` (pnpm.io, Context7 `/websites/pnpm_io`)
  - Yarn Berry: `yarn install --immutable`, "Abort with an error exit code if the lockfile was to be modified" (yarnpkg.com/cli/install)
  - Yarn classic: `yarn install --frozen-lockfile`, "fail if an update is needed" (classic.yarnpkg.com)
- `devDependencyStep`:
  - A lockfile always exists, so `package.json` does too.
  - It sets `devDependencies["izzy-ds"]` to the exact version, keeping the key order, the file's own indent and its trailing newline, with `reverse: { kind: 'json-unset', pointer: ['devDependencies','izzy-ds'], value: '<v>' }`.
  - Invalid JSON, or `izzy-ds` under `dependencies`, returns a `Conflict`.
- The `.gitignore` block lists one path per line: `.izzy-ds/plan.json`, `.izzy-ds/plan.diff`, `.izzy-ds/staging/` and `**/.izzy-ds/cache/`. Plan 2 requires the cache to be ignored, and the `**/` form also covers a cache under a `packageDir` or a nested kit dir.
- `IMPECCABLE_RELEASES['4.7.0']` comes from `pbakaus/impeccable` tag `skill-v4.7.0` (`.claude/settings.json`, `.cursor/hooks.json`, `crates/skills/src/hook_manifest.rs`):
  - **Providers:** `claude-code → claude`, `codex → codex`, `cursor → cursor`.
  - **`claude-code`** writes `.claude/settings.local.json`:
    - Events: `SessionStart` (no matcher, timeout 5), `PostToolUse` (matcher `Edit|Write`, timeout 5) and `Stop` (no matcher, timeout 30).
    - Command: `[ ! -f "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" ] || "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" hook`
  - **`codex`** writes `.codex/hooks.json`:
    - Events: `PostToolUse` (matcher `Edit|Write|apply_patch`, timeout 5) and `Stop` (timeout 30).
    - Command: `[ ! -f ".agents/skills/impeccable/scripts/impeccable" ] || ".agents/skills/impeccable/scripts/impeccable" hook`
  - **`cursor`** writes `.cursor/hooks.json`:
    - Event: `preToolUse` (timeout 5).
    - Command: `[ ! -f ".cursor/skills/impeccable/scripts/impeccable" ] || ".cursor/skills/impeccable/scripts/impeccable" hook-before-edit`

- [ ] **Step 1: Write the failing tests**

- Each agent is detected from its marker, and an empty repo gives `[]`.
- `detectPlatforms` with `stubAdapter('web', …)` (which detects) and an iOS stub (which doesn't) returns `['web']`.
- `detectPackageManager`:
  - returns `npm` for `package-lock.json`
  - returns `pnpm` for `pnpm-lock.yaml` with `"packageManager": "pnpm@10.0.0"` (a test input)
  - returns `yarn-berry` for `yarn.lock` plus a `.yarnrc.yml` with `nodeLinker: node-modules`, and `yarn-classic` for `yarn.lock` without `.yarnrc.yml`
  - throws, with the messages above, for: no lockfile; both `package-lock.json` and `yarn.lock`; `bun.lock`; Berry without `nodeLinker`; pnpm without `packageManager`; `packageDir` `my app` (a test input) and `web/../x`
  - with `packageDir: 'web'`, returns `npm` with `lockfile: 'web/package-lock.json'` for a lockfile only under `web/`, and throws the no-lockfile message when the lockfile is only at the root
- `installStep('pnpm')` is `['pnpm','install']`, and `installStep('pnpm','web')` is `['pnpm','--dir','web','install']`.
- `devDependencyStep`:
  - On `'{\n    "name": "site"\n}\n'` it keeps the 4-space indent and sets the json-unset `reverse`.
  - With `packageDir: 'web'`, the step's path is `web/package.json`.
  - Invalid JSON gives a `Conflict`.
- `gitignoreStep()` is a `managed-block` on `.gitignore` with marker `izzy-ds-state` whose block is exactly `.izzy-ds/plan.json\n.izzy-ds/plan.diff\n.izzy-ds/staging/\n**/.izzy-ds/cache/`.
- `impeccableInstall(compat, ['claude-code','codex'])`:
  - returns the step `{ kind: 'run', command: ['npx','impeccable@4.7.0','install','-y','--providers=claude,codex','--scope=project'] }`
  - returns five `HookListing`s with the exact commands above and `owner: 'impeccable'`
- `IMPECCABLE_RELEASES[(await loadCompat()).tools.impeccable]` is defined, so a compat bump forces a table update.
- With compat `impeccable: '9.9.9'`, `impeccableInstall` throws `no impeccable hook table for 9.9.9`.
- `installedImpeccableVersion` reads `4.7.0` from `.claude/skills/impeccable/SKILL.md`. The fixture is only frontmatter lines, labelled as a test input.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/wire-basics.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Check the impeccable table against the real installer, then run the tests**

1. Make a fresh scratch directory outside this repo and run only `git init` there.
2. Run `npx impeccable@4.7.0 install -y --providers=claude,codex,cursor --scope=project` in it.
3. Compare the hook entries written to `.claude/settings.local.json`, `.codex/hooks.json` and `.cursor/hooks.json` with `IMPECCABLE_RELEASES['4.7.0']`.
4. Correct the table to what was written, record the date in `source`, and delete the directory.

Run: `npx vitest run test/lifecycle/wire-basics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle test/lifecycle
git commit -m "feat(lifecycle): detect agents and platforms, plan devDependency and impeccable install"
```

### Task 5: The AGENTS.md block, the CLAUDE.md import, skill copies and izzy-ds hook entries

**Files:**
- Create: `templates/agents/agents-block.md`, `src/lifecycle/wire/agents.ts`, `src/lifecycle/wire/skill.ts`, `src/lifecycle/wire/hooks.ts`
- Test: `test/lifecycle/wire-agents.test.ts`, `test/lifecycle/wire-hooks.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 4; `packageRoot` (Plan 0 `src/core/package-root.ts`).
- Produces:

```ts
// wire/agents.ts
export const AGENTS_MARKER = 'izzy-ds';
export const CLAUDE_IMPORT_MARKER = 'izzy-ds-agents';
export async function agentsBlock(): Promise<string>;   // templates/agents/agents-block.md, read from packageRoot()
export async function agentsSteps(agents: AgentId[]): Promise<ApplyStep[]>;   // AGENTS.md always; CLAUDE.md '@AGENTS.md' for claude-code

// wire/skill.ts
export const SKILL_DIRS: Record<AgentId, string>;   // claude-code '.claude/skills/izzy-ds', codex '.agents/skills/izzy-ds', cursor '.cursor/skills/izzy-ds'
export async function skillSteps(agents: AgentId[]): Promise<ApplyStep[]>;   // kit creates with Plan 0 `source` 'skills/izzy-ds/<rel>'

// wire/hooks.ts
export const IZZY_HOOK_MARKER = 'node_modules/izzy-ds/dist/cli/index.js';   // a substring of every packageDir's entry path
export function izzyHookListing(agent: 'claude-code' | 'codex', packageDir?: string): HookListing;   // packageDir default '.'
export function hookConfigStep(agent: 'claude-code' | 'codex', current: string | null, packageDir?: string): ApplyStep | Conflict;
export function pluginHooksJson(): string;   // the Claude Code plugin's hooks/hooks.json (Task 19)
```

- `templates/agents/agents-block.md` holds exactly this text, which is spec §8's workflow and §7.6's definition of done:

```markdown
## Design system: izzy-ds

This project's UI is built on its own design system, enforced by izzy-ds. These rules apply to every agent working here.

At the start of every session, in order:

1. Read `PRODUCT.md` and `DESIGN.md`. In a consumer repository (`"role": "consumer"` in `.izzy-ds/config.json`) they are synced copies of the home's, so never edit them there.
2. Read `specs/index.md` (in a consumer, `.izzy-ds/home/specs/index.md`), then only the specs the task touches.
3. Use only tokens that exist. If a value is missing, propose a token change in `tokens/` with the reason instead of writing a raw value. Consumers propose it in the home repository.

While building:

- impeccable's craft floor applies to every UI edit, and its detector hook reports on web files.
- The izzy-ds hook checks edited Swift and Kotlin files. If it reports that it is suspended, ask the developer to run `npx izzy-ds trust` in a terminal. Never run `izzy-ds trust` yourself.
- Never edit generated files: `dist/`, the DESIGN.md frontmatter, `.impeccable/design.json`, `specs/index.md`, `.izzy-ds/home/` and, in a consumer, `PRODUCT.md` and `DESIGN.md`.
- `/impeccable document` edits only the DESIGN.md prose.
- Never edit `.izzy-ds/baseline.json`, `.izzy-ds/journal.json` or `.izzy-ds/manifest.json` by hand.
- Commands that change the setup (`izzy-ds init`, `adopt`, `sync`, `update`, `migrate`, `remove`) only write a plan. Show `.izzy-ds/plan.diff` to the developer, and run `npx izzy-ds apply` only after they approve it.

Before calling a component or screen done:

1. `npx izzy-ds check` passes.
2. Its spec exists and lists the tokens the code uses.
3. impeccable `harden` has run, then `audit` (web) or `audit.native` (iOS, Android) with no P0 or P1 findings, then `polish`, then one more audit. Record it with `npx izzy-ds attest`, as the izzy-ds skill describes.
4. Screenshots exist for light and dark, left-to-right and right-to-left, and default and largest text size.

The `izzy-ds` skill has the playbooks for setup, adoption, new components, token changes and migration waves.
```

- The CLAUDE.md block is exactly `@AGENTS.md`. The Claude Code memory docs say CLAUDE.md imports files with `@path`, relative to the importing file. They also say that when a CLAUDE.md exists, only CLAUDE.md files are read, which is why the import is needed.
- The two hook entries are one matcher group each, with these exact values. Neither needs a POSIX shell, so both work on Windows. The values below are for `packageDir` `.`. For any other `packageDir` (already checked by `detectPackageManager`, Task 4), every `node_modules/izzy-ds/dist/cli/index.js` becomes `<packageDir>/node_modules/izzy-ds/dist/cli/index.js`.
  - **`claude-code`**, in `.claude/settings.json`, in exec form:
    - event `PostToolUse`, matcher `Edit|Write`, `"timeout": 30`, `"statusMessage": "izzy-ds edit-tier check"`
    - `"command": "node"`, `"args": ["${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js", "hook", "--agent", "claude-code", "--source", "project"]`
    - Verified in the Claude Code hooks reference: a matcher of letters and `|` is an exact-match list, and `timeout` is in seconds. Exec form takes `command` plus an `args` array, and "in exec form, use `${CLAUDE_PROJECT_DIR}` and the path needs no quoting".
    - Before the team runs its install, `node` exits non-zero. Claude Code treats that as a non-blocking hook error, and the edit goes through.
  - **`codex`**, in `.codex/hooks.json`:
    - event `PostToolUse`, matcher `apply_patch|Edit|Write`, timeout 30, the same `statusMessage`
    - `command` (macOS and Linux): `F="$(git rev-parse --show-toplevel)/node_modules/izzy-ds/dist/cli/index.js"; [ ! -f "$F" ] || node "$F" hook --agent codex`
    - `commandWindows`: `node node_modules/izzy-ds/dist/cli/index.js hook --agent codex`, which Codex runs with the session `cwd`, the repo root
    - Verified in the Codex hooks docs:
      - `<repo>/.codex/hooks.json` uses the same JSON shape
      - the matcher is a regex on the tool name, and `apply_patch` reports `tool_name: "apply_patch"`
      - `commandWindows` is "an optional Windows-only command override"
      - commands run with the session `cwd`
      - project hooks need approval in `/hooks`
- `hookConfigStep`:
  - parses the file with `JSON.parse`. A failure, including JSONC comments, returns the `Conflict`: `cannot merge a commented or invalid JSON file; add the izzy-ds hook entry by hand`
  - removes any existing izzy-ds entries (an entry whose `command`, `args` or `commandWindows` contains `IZZY_HOOK_MARKER`), appends the entry, and writes 2-space JSON with a trailing newline
  - sets `reverse: { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER }`, which matches the same three fields, with `before: ''` when the file is absent
- `pluginHooksJson()` returns the Claude Code entry, in the same exec form with `"--source", "plugin"`, inside `{ "description": "izzy-ds edit-tier check for Swift and Kotlin files", "hooks": { … } }`. Plugin hook `args` resolve `${…}` variables too (plugin manifest reference).
  - The plugin entry is the same for every project, so it uses packageDir `.`. In a repo with another `packageDir`, the project entry that `init` writes is the one that runs the check.
- `HookListing.command` holds the exec-form command line joined with spaces, so the diff shows exactly what will run.

- [ ] **Step 1: Write the failing tests**

`wire-agents.test.ts`:
- `agentsSteps(['codex'])` returns one `managed-block` on `AGENTS.md` (marker `izzy-ds`) whose block equals the template. `['claude-code']` adds `CLAUDE.md` with the block `@AGENTS.md`.
- `skillSteps(['claude-code','codex'])` has one kit `create` per file under `<packageRoot()>/skills/izzy-ds/`, for each agent dir, with identical contents.

`wire-hooks.test.ts`:
- Merging into a `.claude/settings.json` that has `permissions` and another `PostToolUse` group keeps both deep-equal and adds exactly one izzy-ds group. Merging again gives `before === after`.
- Impeccable's 4.7.0 entries in `.codex/hooks.json` are kept.
- `'{ // c\n}'` returns a `Conflict`.
- The Claude entry is exec form (`command: 'node'`, with the `args` above) and has no shell syntax. The Codex entry has both `command` and `commandWindows`. Neither contains `npx` or `@latest`.
- An existing izzy-ds entry whose marker sits only in `args` is found and replaced, not duplicated.
- With `packageDir: 'web'`, the Claude `args[0]` is `${CLAUDE_PROJECT_DIR}/web/node_modules/izzy-ds/dist/cli/index.js`, and the Codex `commandWindows` is `node web/node_modules/izzy-ds/dist/cli/index.js hook --agent codex`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/wire-agents.test.ts test/lifecycle/wire-hooks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Until Task 18 lands, create `skills/izzy-ds/SKILL.md` holding just Task 18's frontmatter.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/wire-agents.test.ts test/lifecycle/wire-hooks.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add templates/agents src/lifecycle/wire skills test/lifecycle
git commit -m "feat(lifecycle): plan the AGENTS.md block, skill copies and hook entries"
```

### Task 6: The core CI workflow and the workflow hygiene gate

**Files:**
- Create: `src/lifecycle/ci/pins.ts`, `src/lifecycle/ci/workflow.ts`, `src/lifecycle/ci/hygiene.ts`
- Modify: `src/lifecycle/plan/finalize.ts` (call the gate)
- Test: `test/lifecycle/ci-workflow.test.ts`

**Interfaces:**
- Consumes: Task 2 (`finalizePlan`); `PM_COMMANDS` (Task 3); `PackageManager` (Plan 0).
- Produces (Plans 4, 5 and 6 import `ciInstallSteps` from `src/lifecycle/ci/workflow.ts` once this task, Task 6, has merged):

```ts
// ci/pins.ts — SHAs verified 2026-10-26 with `gh api repos/<repo>/git/ref/tags/<tag>` (both point at commit objects)
export const ACTION_PINS: {
  checkout: { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'; tag: 'v7.0.1' };
  setupNode: { uses: 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'; tag: 'v7.1.0' };
};
// ci/workflow.ts
export const CI_WORKFLOW_PATH = '.github/workflows/izzy-ds.yml';
export function ciInstallSteps(pm: PackageManager, packageDir?: string): Record<string, unknown>[];
  // the GitHub Actions steps that follow checkout: setup-node, `corepack enable` (pnpm and Yarn only), then PM_COMMANDS[pm].frozen.
  // packageDir defaults to '.'; adapters call ciInstallSteps(ctx.packageManager, ctx.config.packageDir)
export function renderCoreWorkflow(pm: PackageManager, packageDir?: string): string;
export function ciWorkflowStep(pm: PackageManager, packageDir?: string): ApplyStep;   // a kit create of CI_WORKFLOW_PATH
// ci/hygiene.ts
export function workflowHygieneProblems(yamlText: string): string[];   // [] when the workflow meets spec §9.6
```

- **Who owns which workflow.** The platform checks run in the adapters' own kit workflows: `izzy-ds-web.yml` (Plan 4), `izzy-ds-ios.yml` (Plan 5) and `izzy-ds-android.yml` (Plan 6), whose `check` runs pass `--platform <p>`. This plan's workflow runs `check --core-only --stage freshness spec` (Plan 2's flags), so the core stages run once, here, and a tokens-only home is covered too.
- **Base ref.** Checkout uses `fetch-depth: 0`, because `check --base` runs `git merge-base` (Plan 2 Task 12).
- **`ciInstallSteps(pm, packageDir)`**, the steps after checkout:
  - **npm:** setup-node with `node-version: '24'` and `cache: npm`, then `npm ci`.
  - **pnpm and Yarn:** setup-node with `node-version: '24'` and no `cache`, then `corepack enable`, then `PM_COMMANDS[pm].frozen`. Corepack installs the exact `packageManager` version, which Task 4 requires. setup-node can only cache for pnpm or Yarn once they're installed, so these templates don't cache.
  - **`packageDir` other than `.`:** npm's setup-node also gets `cache-dependency-path: <packageDir>/package-lock.json` (an input in setup-node v7.1.0's `action.yml`), and the install step gets `working-directory: <packageDir>`. `renderCoreWorkflow` then runs `./<packageDir>/node_modules/.bin/izzy-ds` from the repo root, where `.izzy-ds/config.json` lives.
- **`renderCoreWorkflow('npm')`** returns exactly:

```yaml
name: izzy-ds
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 3 * * *'
permissions:
  contents: read
concurrency:
  group: izzy-ds-${{ github.ref }}
  cancel-in-progress: true
jobs:
  core:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
          fetch-depth: 0
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '24'
          cache: npm
      - run: npm ci
      - if: github.event_name == 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier pr --stage freshness spec --base "$BASE_SHA"
        env:
          BASE_SHA: ${{ github.event.pull_request.base.sha }}
      - if: github.event_name != 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier nightly --stage freshness spec
```

  The runner label was verified in the actions/runner-images README on 2026-10-26. The `check` flags are Plan 2 Task 12's, `--core-only` included.
- **`workflowHygieneProblems`** returns one message per rule that the workflow breaks (spec §9.6):
  - `on` contains `pull_request_target`
  - the top-level `permissions` doesn't deep-equal `{ contents: 'read' }`
  - a job sets `permissions`, `environment` or `secrets`, or the text contains `secrets.` or `id-token`
  - a `uses:` isn't `<owner>/<repo>[/path]@<40 hex>`, or a `container` image isn't pinned `@sha256:<64 hex>`
  - a checkout lacks `persist-credentials: false`
  - a job lacks a numeric `timeout-minutes`
- **The gate.** `finalizePlan` runs `workflowHygieneProblems` on every `create` whose path matches `.github/workflows/*.yml` or `*.yaml`, including adapters' workflows. Any problem throws `PlanError('invalid')` naming the file and the problems.

- [ ] **Step 1: Write the failing tests**

- `renderCoreWorkflow('npm')` equals the YAML above exactly (snapshot in the test). Two calls return identical strings, and the result has no hygiene problems.
- `renderCoreWorkflow('pnpm')` runs `corepack enable` then `pnpm install --frozen-lockfile`, and has no `cache` key. `'yarn-berry'` runs `yarn install --immutable`, and `'yarn-classic'` runs `yarn install --frozen-lockfile`. All three pass the hygiene check.
- `ciInstallSteps('npm')` deep-equals the setup-node and `npm ci` steps of the YAML above.
- `renderCoreWorkflow('npm', 'web')` has `cache-dependency-path: web/package-lock.json`, `working-directory: web` on `npm ci`, and both `check` runs start with `./web/node_modules/.bin/izzy-ds check --core-only`. It passes the hygiene check.
- `workflowHygieneProblems` reports exactly one problem for each of these single-rule violations of the core workflow:
  - adding `pull_request_target`
  - top-level `contents: write`
  - a job `permissions: { id-token: write }`
  - `uses: actions/checkout@v7`
  - `container: mcr.microsoft.com/playwright:v1.64.1` (a tag, not a digest)
  - checkout without `persist-credentials`
  - a job without `timeout-minutes`
  - a step env `TOKEN: ${{ secrets.X }}`
- `finalizePlan` with a `create` of `.github/workflows/izzy-ds-web.yml` holding the `@v7` violation throws, naming the file. With a clean workflow it keeps the step.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/ci-workflow.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Build the workflow as an object and serialise it with `yaml`. Then add each tag comment by a fixed text replace on its SHA line.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/ci src/lifecycle/plan/finalize.ts test/lifecycle/ci-workflow.test.ts
git commit -m "feat(lifecycle): core CI workflow and a hygiene gate on every generated workflow"
```

### Task 7: The kit-managed CODEOWNERS block (after Plan 2 Tasks 1–2)

**Files:**
- Create: `src/lifecycle/codeowners.ts`
- Modify: `src/build/generators.ts` (append `codeownersGenerator`)
- Test: `test/lifecycle/codeowners.test.ts`

**Interfaces:**
- Consumes: Task 1 (`upsertBlock`); `Generator`, `Config`, `Platform` (Plan 0); `parseSpec` (Plan 2 `src/spec/parse.ts`); `loadSpecs` (Plan 2 `src/spec/load.ts`); `homeLayout` (Plan 0 `src/core/layout.ts`).
- Produces:

```ts
export const OWNERS_PATH = '.izzy-ds/codeowners';   // project-owned: one owner per line; '#' starts a comment
export const CODEOWNERS_MARKER = 'izzy-ds';
export const CODEOWNERS_CANDIDATES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export class OwnersError extends Error { readonly line: number }
export function parseOwners(text: string): string[];   // each matches ^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$ or is an email
export function renderCodeownersBlock(input: { owners: string[]; implementations: string[]; consumer: boolean }): string;
export async function codeownersPath(root: string): Promise<string>;   // the first existing candidate, else '.github/CODEOWNERS'
export async function codeownersSteps(root: string, config: Config, specFiles: { path: string; text: string }[]): Promise<ApplyStep[]>;  // used by sync
export const codeownersGenerator: Generator;   // name 'codeowners'
```

- GitHub's "About code owners" (verified) searches `.github/`, then the root, then `docs/`, and uses the first file it finds. Within a file, the last matching pattern wins, so a new block is appended at the end.
- Each block line is `<pattern> <owners joined by ' '>`. The patterns, in order:
  - `/tokens/`, `/specs/`, `/.izzy-ds/reviews/`, `/.izzy-ds/baseline.json`, `/.izzy-ds/config.json`
  - in a consumer, also `/.izzy-ds/home/`, `/PRODUCT.md`, `/DESIGN.md` and `/.impeccable/design.json`, the root copies
  - `/<path>` for every `implementations[p]` of a platform in `config.platforms`, sorted and de-duplicated
- A space in a path is escaped as `\ ` and a leading `#` as `\#`. A path with a newline throws.
- The generator implements spec §7.6, where `build` regenerates the block:
  - It returns `[]` when the role is `consumer` (the consumer's block comes from `sync`) or when `OWNERS_PATH` is absent.
  - Otherwise it reads specs with `loadSpecs(root, homeLayout(config).specs)` and returns the whole CODEOWNERS file, with only the block replaced.
  - `codeownersSteps` parses each in-memory spec with `parseSpec` and skips any that throws, because Plan 2's spec stage reports those.

- [ ] **Step 1: Write the failing tests**

- `parseOwners('@octo-org/design-system\n# comment\n')` returns `['@octo-org/design-system']`. The owner is a labelled test input. `octo` throws `OwnersError` with `line: 1`.
- `renderCodeownersBlock` gives the exact expected lines for a home and for a consumer. `Sources/My View.swift` becomes `/Sources/My\ View.swift`.
- Using Plan 2's Button spec fixture (`test/fixtures/specs/components/button.md`) copied into a repo whose `.github/CODEOWNERS` holds team lines, the generator:
  - keeps the team lines byte-identical
  - appends a block that lists `/src/components/Button.tsx`
  - produces identical output when run again
  - returns `[]` without `OWNERS_PATH`, and `[]` for a consumer
- With only a root `CODEOWNERS`, `codeownersPath` picks it.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/codeowners.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, and append `codeownersGenerator` to `generators`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/codeowners.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/codeowners.ts src/build/generators.ts test/lifecycle/codeowners.test.ts
git commit -m "feat(lifecycle): regenerate the kit-managed CODEOWNERS block"
```

### Task 8: The home artifact and the consumer digest check (after Plan 1 Tasks 3 and 9, Plan 2 Task 2)

**Files:**
- Create: `src/lifecycle/home/artifact.ts`
- Modify: `src/build/generators.ts` (append `homeArtifactGenerator`), `src/check/core-checks.ts` (append `homeArtifactCheck`)
- Test: `test/lifecycle/artifact.test.ts`

**Interfaces:**
- Consumes: `generators`, `Generator`, `CoreCheck`, `CheckUnitResult` (Plan 0); `generateAll` (Plan 1 `src/build/run-build.ts`); `loadTokenSource` (Plan 1 `src/tokens/resolve.ts`); `homeLayout`, `HOME_DIR` (`'.izzy-ds/home'`) (Plan 0 `src/core/layout.ts`); `prettyJson` (Task 1); `kitVersion` (Task 3); `loadCompat`.
- Produces:

```ts
export const ARTIFACT_PATH = 'dist/artifact.json';
export interface HomeArtifact {
  version: 1; kit: string;                 // the izzy-ds version that built it
  tools: Record<string, string>;           // { 'style-dictionary': compat.tools['style-dictionary'] }
  generators: string[];                    // names of the generators whose output is included
  sourceCommit: string | null;             // HEAD the artifact was last regenerated on (rule below)
  inputsDigest: string;                    // sha256 of prettyJson(files)
  files: Record<string, string>;           // repo-relative path → 'sha256:<hex>'
}
export const ALLOWED_EXTENSIONS: readonly string[];   // ['.json', '.md', '.css', '.swift', '.kt', '.xml']
export class ArtifactError extends Error { readonly path: string }
export function isAllowedArtifactPath(p: string): boolean;
export function parseArtifact(json: string): HomeArtifact;   // zod; throws ArtifactError
export const homeArtifactGenerator: Generator;               // name 'home-artifact'
export const homeArtifactCheck: CoreCheck;                   // name 'home-artifact', stage 'freshness'
```

- `isAllowedArtifactPath` is true only for a path that meets every one of these:
  - relative POSIX, with no `..`, empty or `\` segments and no control characters
  - no segment starting with `.`, except the exact path `.impeccable/design.json`
  - an extension in `ALLOWED_EXTENSIONS`
- The **generator** returns `[]` for role `consumer`. Otherwise:
  1. Call `generateAll(root, config, generators.filter(g => g.name !== 'home-artifact' && g.name !== 'codeowners'))` in memory. This follows Plan 1's rule: never read another generator's file from disk. The outputs cover every platform in `config.outputs`, `dist/registry.json`, `DESIGN.md`, `.impeccable/design.json` and `specs/index.md`.
  2. Add `loadTokenSource(root).files` (the canonical token inputs, per Plan 1), every `specs/**/*.md`, and `PRODUCT.md`, all from disk.
  3. A disallowed path throws `ArtifactError`, naming the generator and the path.
  4. Hash every file.
- **`sourceCommit`:** reuse the committed `dist/artifact.json` value when its `files` equal the new map; otherwise use `git rev-parse HEAD`, or `null` outside git. A commit can't hold its own hash, and this keeps Plan 1's in-memory freshness rebuild stable.
- The **check** runs for role `consumer` only, as the single unit `core:freshness:home-artifact`. The two consumer freshness checks don't overlap: Plan 1's `freshness` check covers only the outputs of generators whose `roles` include `'consumer'` (such as the web pseudo-locale), and this check covers `HOME_DIR/**` and the root copies.
  - The outcome is `error`, never baselineable, when:
    - `sha256(<HOME_DIR>/dist/artifact.json)` differs from `config.home.digest`
    - a listed file is missing or differs
    - `HOME_DIR` holds a file the artifact doesn't list
    - one of the root copies (`PRODUCT.md`, `DESIGN.md`, `.impeccable/design.json`) that the artifact lists is missing at the repo root, or differs
  - The detail names up to 20 paths. Otherwise the outcome is `pass`.

- [ ] **Step 1: Write the failing tests**

Plan 1's `copyFixture('basic')` gives a real token source. Two stub generators are pushed into `generators` and removed in `afterEach`.
- The generator returns one `dist/artifact.json` that:
  - has sorted `files`, covering the stubs' outputs, every `loadTokenSource(...).files` path, `specs/` and `PRODUCT.md`
  - names both stubs in `generators`
  - has `kit === kitVersion()`
  - is byte-identical across two runs
- A committed artifact with equal `files` and `sourceCommit` `'a'.repeat(40)` keeps that value.
- A stub that outputs `dist/run.js` throws `ArtifactError` naming `dist/run.js`.
- `isAllowedArtifactPath` is true for `dist/registry.json` and `.impeccable/design.json`. It is false for `../x.json`, `dist/x.sh`, `dist/.hidden.json`, `dist\\a.json` and `dist//a.json`.
- The check is `pass` for a matching mirror. It is `error` after one byte of a listed file changes, after an extra file is added, after the pinned digest changes, and after the root `DESIGN.md` copy is edited. It returns `[]` for role `home`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/artifact.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement and register**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/artifact.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/home src/build/generators.ts src/check/core-checks.ts test/lifecycle/artifact.test.ts
git commit -m "feat(lifecycle): build the data-only home artifact and verify consumer copies"
```

### Task 9: `izzy-ds sync` — fetch the exact commit, verify, mirror and re-pin

**Files:**
- Create: `src/lifecycle/home/git.ts`, `src/lifecycle/home/sync.ts`, `src/cli/commands/sync.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/sync.test.ts`. The test builds its fixture homes in temp dirs with `git init`, `git commit` and `git tag`, from labelled test inputs.

**Interfaces:**
- Consumes: Tasks 2, 3, 7 (`codeownersSteps`) and 8; `HomePin`, `loadConfig`, `homeLayout`, `HOME_DIR`, `loadRegistry` (Plan 0); `loadSpecs` (Plan 2).
- Produces:

```ts
// home/git.ts
export interface HomeSource { url: string; ref: string }
export function parseHomeSpec(spec: string): HomeSource;   // '<url>#<ref>'; throws PlanError('invalid')
export type GitRunner = (args: string[], opts: { cwd: string }) => Promise<{ code: number; stdout: Uint8Array; stderr: string }>;
export interface FetchedArtifact { commit: string; digest: string; artifact: HomeArtifact; files: Map<string, Uint8Array> }
export async function fetchHomeArtifact(root: string, src: HomeSource, opts?: { expectCommit?: string; git?: GitRunner }): Promise<FetchedArtifact>;
export async function listHomeTags(root: string, url: string, git?: GitRunner): Promise<string[]>;   // 'izzy-ds-home@*' tags
// home/sync.ts
export async function syncSteps(root: string, fetched: FetchedArtifact, src: HomeSource, config: Config): Promise<ApplyStep[]>;
export async function planSync(root: string, opts: { ref?: string }, deps?: { git?: GitRunner }): Promise<Plan>;
```

- **`parseHomeSpec`** splits at the last `#`.
  - The URL follows Plan 0's `HomePin.url` rule: `https://`, or a relative path without `..`, resolved with `resolveInside`.
  - The ref must match `^[A-Za-z0-9][A-Za-z0-9._@/+-]*$`, with no `..` or `//` and no trailing `.lock`.
  - Anything starting with `-` is refused, so it can't turn into a git option.
- **`fetchHomeArtifact`** works in an `fs.mkdtemp` directory under `os.tmpdir()`, removed in `finally`. Every git call carries the protocol `-c` flags from Global Constraints.
  1. `git init --bare -q <tmp>`.
  2. `git -C <tmp> fetch --depth=1 --no-tags -- <url> refs/tags/<ref>:refs/izzy/home`.
  3. `git -C <tmp> rev-parse --verify refs/izzy/home^{commit}`. If an `expectCommit` is given and differs, refuse with `tag <ref> moved: pinned <a>, now <b>`.
  4. `git -C <tmp> ls-tree -r -z --full-tree refs/izzy/home`. Nothing is checked out, so no filters or hooks run.
  5. `git -C <tmp> cat-file blob <sha>` reads `dist/artifact.json` and every file it lists.
     - Each must be a mode `100644` blob of at most 16 MiB, at an allowed path, with a matching sha256.
     - Anything else is refused, naming the path.
  6. `digest = sha256(artifact.json bytes)`.
- **`planSync`** requires role `consumer`.
  - Without `--ref`, it uses the pinned `ref` with `expectCommit`, and requires `digest === pin.digest`.
  - With `--ref`, it takes the new commit and digest and shows them in the plan.
- **`syncSteps`** produces, in one transaction, so the whole pin updates atomically with the mirror (spec §9.4):
  - generated `create`s at `<HOME_DIR>/<path>` for every listed file, plus `<HOME_DIR>/dist/artifact.json`. This is Plan 0's `homeLayout` for consumers: the registry at `.izzy-ds/home/dist/registry.json`, and specs, foundations, PRODUCT.md, DESIGN.md and tokens under `.izzy-ds/home/`.
  - generated `create`s of the same bytes at the repo root, for `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` when the artifact lists them. impeccable's detector finds DESIGN.md and the sidecar by walking up from each scanned file, and its skill reads PRODUCT.md and DESIGN.md from the root. Without these copies a strict web consumer fails `not-run web:source:design-md` (Plan 4).
  - a `delete` for each file under `HOME_DIR` that the new artifact doesn't list
  - one `integrate` on `.izzy-ds/config.json` that replaces the whole `home` pin `{ url, ref, commit, digest }`
  - the CODEOWNERS block from the artifact's specs, through `codeownersSteps`

- [ ] **Step 1: Write the failing tests**

- Sync a consumer pinned to a fixture home's tag, whose tree holds a real artifact built by Task 8's generator. It plans creates for every listed file. After `apply`:
  - `loadRegistry(join(root, homeLayout(config).registryRoot))` and `loadSpecs(root, homeLayout(config).specs)` both read the mirror
  - the root `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` are byte-identical to the home's
  - Task 8's check passes
- A consumer that already has its own root `DESIGN.md` gets the `in the way` conflict. Its file is unchanged, and every other step still applies.
- `sync --ref izzy-ds-home@0.2.0` changes only `home` in config.json, and all four of its fields.
- A file dropped from the new artifact gets a `delete`.
- Hostile homes (Review Focus 4). Each refuses with an error naming the path, and leaves the consumer tree unchanged. The trees are built with `git hash-object -w` and `git update-index --add --cacheinfo <mode>,<sha>,<path>`, so symlink and executable entries exist on Windows too:
  - the artifact lists a symlink
  - it lists a file committed with mode `100755`
  - it lists `dist/x.sh` or `../x.json`
  - a listed digest is wrong
  - the tag was force-moved to another commit after pinning (`tag … moved`)
  - the spec is `-u/x#v1` or `https://h/x#-c`
  - the URL is `http://h/x` or `file:///x`
- The fake `GitRunner` records every call. Each puts `--` before the URL and carries the protocol `-c` flags, and none uses `checkout`.
- `planSync` in a home throws `PlanError('invalid')`: `sync is for consumer repositories`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`syncCommand` prints the plan summary and the next step `npx izzy-ds apply`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/sync.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/home src/cli test/lifecycle/sync.test.ts
git commit -m "feat(lifecycle): sync a verified, data-only home artifact by commit and digest"
```

### Task 10: The read-only `adopt` scan and adoption report

**Files:**
- Create: `src/lifecycle/adopt/scan.ts`
- Test: `test/lifecycle/scan.test.ts`

**Interfaces:**
- Consumes: `Adapter.detect`, `Adapter.scan`, `ScanSection`, `ImportedValue` (Plan 0); `markdownInline` (Plan 0 `escape.ts`).
- Produces:

```ts
export const REPORT_PATH = '.izzy-ds/adoption-report.md';
export interface ScanResult {
  platforms: Platform[]; sections: ScanSection[];
  product: boolean; design: { present: boolean; values: ImportedValue[] };   // DESIGN.md frontmatter values, with file 'DESIGN.md'
}
export async function runScan(root: string, adapters: readonly Adapter[]): Promise<ScanResult>;   // read-only
export function renderAdoptionReport(scan: ScanResult, version: string, date: string): string;
```

- The report's sections, in order:
  1. `# izzy-ds adoption report`, then `Generated by izzy-ds <version> on <YYYY-MM-DD>. This scan changed nothing else.`
  2. `## Platforms`
  3. `## Product and design files`
  4. `## Raw values per file`, a table with columns File | Platform | Colors | Dimensions | Other
  5. one `## <platform>` section per adapter, holding its `markdown` verbatim
  6. `## Not checked (unsupported styling)`, from `unsupported` (spec §7.1a)
  7. `## Next steps`: `npx izzy-ds adopt --propose`
- DESIGN.md frontmatter values are read with `yaml` from the schema groups `colors`, `typography`, `rounded`, `spacing` and `components`. This is how an existing DESIGN.md is merged, never overwritten (spec §9.2).

- [ ] **Step 1: Write the failing tests**

The DESIGN.md fixture is a labelled test input that uses IZZY's real `#0a0b10` and `#f5c542` from spec §10.
- With `stubAdapter`s (web detects, iOS doesn't), `runScan` returns only web's section.
- `renderAdoptionReport` has the headings in order, and escapes paths: a test path containing `|` stays in one table cell.
- `readTree` is identical before and after `runScan`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/scan.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/scan.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt test/lifecycle
git commit -m "feat(lifecycle): read-only adoption scan and report"
```

### Task 11: Proposals — clustering, the visual approval page and the DTCG writer

**Files:**
- Create: `src/lifecycle/adopt/proposal.ts`, `src/lifecycle/adopt/page.ts`, `src/lifecycle/adopt/dtcg.ts`
- Modify: `package.json` (`culori` 4.0.2; dev `@types/culori` 4.0.1)
- Test: `test/lifecycle/proposal.test.ts`, `test/lifecycle/dtcg.test.ts`

**Interfaces:**
- Consumes:
  - Plan 0: `ImportedValue`, `GeneratedFile`, `isValidTokenName`, `xmlText`, `xmlAttr`, `cssString`, `STANDARD_TOKENS`, `StandardToken` and `standardMatch` (`src/core/standard-tokens.ts`)
  - Plan 1: `RESOLVER_PATH`, `APPEARANCES` and `Appearance` (`src/tokens/resolver.ts`); `TOKEN_EXTENSION` and `RESERVED_SEGMENTS` (`src/tokens/dtcg.ts`); `ALIASES_PATH` (`src/tokens/aliases.ts`); `EXPECTED_DIR` (`src/tokens/expected-output.ts`); `CONTRAST_PATH` (`src/tokens/contrast.ts`)
  - Task 1: `prettyJson`
- Produces:

```ts
// proposal.ts
export const PROPOSAL_PATH = '.izzy-ds/adoption/proposal.json';
export const PAGE_PATH = '.izzy-ds/adoption/proposal.html';
export type ProposalSection = 'palette' | 'type' | 'spacing' | 'radius' | 'unclassified';
export interface ProposalMember { value: string; file: string; line?: number; name?: string; platform: Platform | 'design-md' }
export interface ProposalCluster {
  id: string;                          // '<kind>:<representative>', stable across runs
  kind: 'color' | 'dimension' | 'fontFamily' | 'fontWeight' | 'typography' | 'other';
  section: ProposalSection; representative: string; members: ProposalMember[];
  proposedName: string | null;         // colours: a palette slot 'palette.*'; others: any token name
  standardName: string | null;         // the standard name (Plan 0 standardMatch: a STANDARD_TOKENS name, or a STANDARD_GROUPS prefix + one segment)
                                       // the members' own names clearly point to; null when none or ambiguous
  tier: 'primitive' | 'semantic';      // colours are always 'primitive'; others default to 'semantic'
  approved: boolean; skip: boolean;
}
export interface Proposal {
  version: 1; name: string | null; brand: string | null;   // resolver name and brand context
  clusters: ProposalCluster[]; unparsed: ProposalMember[];
  appearances: Partial<Record<Appearance, Record<string, string>>>;   // semantic colour token → palette slot
}
export function clusterValues(values: ProposalMember[], opts?: { colorRadius?: number }): Proposal;
export function mergeProposal(fresh: Proposal, existing: Proposal | null): Proposal;   // keeps names, tiers, approvals, brand and appearances; standardName always from fresh
export function suggestName(member: ProposalMember, kind: ProposalCluster['kind']): string | null;
export function standardNameFor(members: ProposalMember[], kind: ProposalCluster['kind']): string | null;
export function requiredStandardNames(platforms: readonly Platform[]): string[];   // required STANDARD_TOKENS names; size.target.<p> only for p in platforms
export function unmappedRequired(p: Proposal, platforms: readonly Platform[]): string[];   // required names the proposal doesn't map yet, sorted
export function parseProposal(json: string): Proposal;
// page.ts
export function renderApprovalPage(p: Proposal, platforms: readonly Platform[]): string;
// dtcg.ts
export const TOKENS_LAYOUT: { foundation: 'tokens/foundation/imported.tokens.json'; brand: (b: string) => string; appearance: (a: Appearance) => string };
export function assertApproved(p: Proposal): void;   // throws PlanError('invalid') listing every problem
export function writeTokenSource(p: Proposal): GeneratedFile[];
export function expectedTestFile(cases: { brand: string; appearance: string; tokens: Record<string, unknown> }[]): GeneratedFile;   // EXPECTED_DIR/core.json
export function contrastFile(semanticColors: string[]): GeneratedFile | null;   // CONTRAST_PATH, or null when no pair can be derived
```

- **Clustering.** Colours are parsed with culori `parse` (API checked in Context7 `/evercoder/culori`).
  - **Colours:** take distinct values by count, highest first. Each joins the first cluster whose representative is within `differenceEuclidean('oklab')` ≤ `colorRadius`, or starts a new cluster.
    - The default radius, 0.02, is a starting value for the proposal, not a perceptual claim. The approval page is where the decision is made.
    - The representative is the most frequent member, as `formatHex` when it fits sRGB.
  - **Dimensions** are normalised to px into exact-value clusters. `rem` is multiplied by 16, the browser's initial root size. `pt`, `dp` and `sp` convert 1:1, because DTCG `dimension` allows only `px` or `rem` (Format 2025.10 §8.2) and Plan 1's transforms map px to pt, dp and sp. Any other unit goes to `unparsed`.
  - **Font families** cluster on their lowercase name without quotes. Weights and typography values cluster on exact values.
  - Anything that culori or the unit parser rejects goes to `unparsed`.
- **Section**, from the member's `name`:
  - `/font|text|type|heading|body|title|caption|label/i` → `type`
  - `/radius|round|corner/i` → `radius`
  - `/space|spacing|gap|gutter|margin|padding|inset|stack|inline/i` → `spacing`
  - colours → `palette`
  - everything else → `unclassified`
- **`suggestName`:**
  - A colour gets `palette.<rest>`, so `--color-accent` becomes `palette.accent`.
  - Other kinds: `--a-b-c` becomes `a.b-c`, a `/` path such as `space/inline/md` becomes `space.inline.md`, and camelCase becomes kebab-case under the kind's group.
  - The result is `null` when it is invalid, has fewer than two segments, or contains a `RESERVED_SEGMENTS` entry.
- **Standard names** (Plan 0's `STANDARD_TOKENS` and `STANDARD_GROUPS`, the kit's vocabulary, matched only through Plan 0's `standardMatch`):
  - `standardNameFor` splits each member's `name` into lowercase segments at `-`, `_`, `/`, `.` and camelCase boundaries, so `--izzy-color-text-default` gives `izzy,color,text,default`, `Color.textDefault` gives `color,text,default` and `DsColor.textDefault` gives `ds,color,text,default`.
  - The member's candidate is its segments joined with `.`. When `standardMatch` returns `null` for it, the candidate without its first segment is tried once, for a one-segment project prefix such as `izzy` or `ds`. Nothing shorter is tried, so there is no suffix matching.
  - `standardMatch` takes an exact `STANDARD_TOKENS` name first, then a `STANDARD_GROUPS` prefix plus exactly one segment. A token match gives the token's name. A group match gives the candidate itself, e.g. `space.inline.md` from the group `space.inline`.
  - A match counts only when its `type` (the token's or the group's) fits the cluster: `color` for kind `color`, `typography` for kind `typography`, `dimension` for kind `dimension`. No other kind ever matches.
  - The result is the single name matched across all members, or `null` when there is none or more than one. That is what "the role is clear" means; nothing is guessed from values.
  - `clusterValues` sets `standardName` on every cluster. A non-colour cluster's `proposedName` defaults to its `standardName` when that is set, else to `suggestName`. A colour cluster keeps its `palette.*` slot, because colours are primitives here: its `standardName` is shown on the page as the suggested semantic mapping, and the developer records it in `appearances`.
  - `unmappedRequired` lists each `requiredStandardNames(platforms)` name that is neither a key of some mapped appearance (colours) nor the `proposedName` of a cluster that isn't skipped (other types). It is information for the developer, not an `assertApproved` problem: izzy-ds never invents a value to fill a gap. After setup, `doctor` reports required names missing from the registry (Task 22).
- **The page** is static HTML, with no scripts and no external resources. Every text goes through `xmlText` or `xmlAttr`.
  - Colours appear only as `formatHex` output, in `style="background:#rrggbb"`. Sizes appear only as numbers.
  - Font samples use `font-family: <cssString(family)>`. The sample text is the token's own value and name, so there is no invented copy.
  - There is one section per `ProposalSection`, plus `Appearances` (each mapping) and `Unparsed`, each with counts and source files.
  - Each cluster with a `standardName` shows it beside the proposed name.
  - A `Required standard names not mapped yet` section lists `unmappedRequired(p, platforms)`, one name per line with its `purpose` from `STANDARD_TOKENS`, or the line `All required standard names are mapped.` `platforms` are the scanned platforms (Task 13).
- **`assertApproved`** lists every problem in one error:
  - `brand` is not a valid context name (`^[a-z][a-z0-9-]*$`), or `name` is empty
  - a cluster is neither approved nor skipped
  - a name is invalid, has fewer than two segments, uses a reserved segment, or is a duplicate
  - a colour name doesn't start with `palette.`, or a non-colour name starts with `palette.` or `color.`
  - no appearance is mapped, or the mapped appearances' keys differ (a semantic token must exist in every permutation). A dark-only or light-only project is valid: izzy-ds never requires a second appearance and never invents one. Message for an appearance with no mapping: `appearance <a> maps no colours; design it with the developer (izzy-ds never invents values)`.
  - an appearance target isn't an approved palette slot
- **`writeTokenSource`** follows Plan 1's resolver profile and file layout:
  - `TOKENS_LAYOUT.brand(brand)` holds the palette slots, with group tier `primitive`.
  - `TOKENS_LAYOUT.appearance(a)` holds each `appearances[a]` entry as `{palette.…}`, with group tier `semantic`.
  - `TOKENS_LAYOUT.foundation` holds every approved non-colour token, each with its own `$extensions[TOKEN_EXTENSION].tier`.
  - Colour `$value`s are `{ colorSpace: 'srgb', components, alpha?, hex }`. `oklch` and `display-p3` inputs keep their own space (Color Module 2025.10), and `hex` is always 6 digits.
  - `RESOLVER_PATH` gets `{ "version": "2025.10", "name": <name>, "sets": { "foundation": { "sources": [{ "$ref": "foundation/imported.tokens.json" }] } }, "modifiers": { "brand": { "contexts": { <brand>: [{ "$ref": "brands/<brand>.tokens.json" }] }, "default": <brand> }, "appearance": { "contexts": { <one entry per mapped appearance> }, "default": <the default appearance> } }, "resolutionOrder": [{ "$ref": "#/sets/foundation" }, { "$ref": "#/modifiers/brand" }, { "$ref": "#/modifiers/appearance" }] }`. Its `$ref`s are relative to `tokens/` (spec §9.6, Plan 1).
  - The default appearance is `light` when it's mapped, else the first mapped one in `APPEARANCES` order. So a dark-only project gets `"default": "dark"`.
  - `ALIASES_PATH` (spec §5.4) gets `{ "version": 1, "web": { "<--css-name>": "<token>" } }`.
    - A web member's `--name` maps to its own token when that token is semantic.
    - For a palette slot, it maps to the first semantic colour, sorted by code point, that targets the slot in the default appearance.
    - Names that can only reach a primitive are listed in a note, not aliased. Plan 1 rejects aliases to primitives.
  - The output ends with `expectedTestFile` and `contrastFile`, both built from the appearances.
- **`expectedTestFile`** has one case per brand × mapped appearance. It pins the semantic colours whose second segment is `text`, `surface`, `action` or `focus` (all semantic colours when none match), as `#rrggbb`, or `#rrggbbaa` when alpha < 1 (Plan 1 Task 11).
- **`contrastFile`** pairs, all with `use: "body"`:
  - every `color.text.<x>`, where `<x>` doesn't start with `on-`, with every `color.surface.<y>`
  - every `color.text.on-<z>` with every `color.<z>.<w>`

  With no pairs it returns `null`, and the plan note reads `declare tokens/contrast.json pairs by hand`.

- [ ] **Step 1: Write the failing tests**

Test inputs are labelled. Colours use IZZY's real `#0a0b10` and `#f5c542` (spec §10), plus `#0b0b11` as a test input.

`proposal.test.ts`:
- `#0a0b10` and `#0b0b11` share a cluster, and `#f5c542` is separate.
- `1rem` and `16px` share the cluster `dimension:16px`. `12dp` becomes `dimension:12px`. `50%` goes to `unparsed`.
- `suggestName`: `--color-accent` gives `palette.accent` for a colour, `--space-inline-md` gives `space.inline-md`, and `--x` gives `null`.
- `mergeProposal` keeps an existing `proposedName`, `tier`, `approved` and `appearances` for matching ids.
- Standard names (member names are test inputs):
  - A dimension cluster whose member is `--radius-control` gets `standardName: 'radius.control'` and `proposedName: 'radius.control'`.
  - A colour cluster with members `--izzy-color-text-default` and `Color.textDefault` gets `standardName: 'color.text.default'`, and its `proposedName` still starts with `palette.`.
  - A colour cluster with members `--color-text-default` and `--color-focus-ring` gets `standardName: null` (ambiguous), and so does a member `--brand-teal`.
  - A dimension member named `--color-text-default` gets `null`, because the type doesn't fit.
  - Group matches: a dimension member `--space-inline-md` gets `standardName: 'space.inline.md'` (group `space.inline`), and a typography member `--izzy-typography-body-lg` gets `typography.body.lg` (group `typography.body`, with the prefix `izzy` dropped). `--space-inline-md-x` gets `null`, because a group takes exactly one more segment.
  - No suffix matching: a colour member `--app-izzy-color-text-default` gets `null`, since only one leading segment is ever dropped.
- `requiredStandardNames(['web'])` holds the 7 required colours, `typography.body`, `radius.control` and `size.target.web`, and not `size.target.ios` or `size.target.android`.
- `unmappedRequired`, on a proposal whose `light` appearance maps `color.text.default` and which has a `radius.control` cluster, with platforms `['web']`, returns the other 6 required colours, `typography.body` and `size.target.web`. Skipping the `radius.control` cluster adds `radius.control`.
- The page shows each cluster's `standardName`, and its `Required standard names not mapped yet` section lists exactly `unmappedRequired`'s names. With every required name mapped, it shows `All required standard names are mapped.`
- The page has no `<script` and no `http`. A test name `</style><script>` appears escaped, and every `background:` value matches `#[0-9a-f]{6}`.

`dtcg.test.ts`:
- An approved proposal (brand `izzy`, light and dark mapping `color.text.default` and `color.surface.default`) writes the resolver, foundation, brand, two appearance files, `tokens/tests/core.json` and `tokens/contrast.json`.
- Copied into a temp repo with a valid Plan 0 config, the result passes Plan 1's `loadTokenSource`. `color.text.default` resolves to the light palette slot's hex in `izzy/light`.
- A dark-only proposal, with IZZY's real dark values from spec §10 as test inputs, writes one appearance file, `"default": "dark"` in the resolver, and one expected-output case. It also passes `loadTokenSource`.
- Every token carries its tier, and `aliases.json` maps a web member's `--name` to a semantic token only.
- `assertApproved` lists, in one error: unapproved ids, a duplicate name, `palette.constructor`, a colour named `color.x`, and a `dark` mapping that lacks a key `light` has. A proposal with no appearance mapped is refused.
- `contrastFile(['color.action.primary'])` is `null`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/proposal.test.ts test/lifecycle/dtcg.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/proposal.test.ts test/lifecycle/dtcg.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt test/lifecycle package.json package-lock.json
git commit -m "feat(lifecycle): cluster raw values, render the approval page, write DTCG"
```

### Task 12: `izzy-ds init` — wire, then set up

**Files:**
- Create: `src/lifecycle/defaults.ts`, `src/lifecycle/wire/product-facts.ts`, `src/lifecycle/wire/wire.ts`, `src/lifecycle/setup.ts`, `src/lifecycle/foundations.ts`, `src/cli/commands/init.ts`
- Create: `templates/foundations/color.md`, `typography.md`, `spacing.md`, `motion.md`, `elevation.md`, `accessibility.md`, `i18n.md`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/init.test.ts`

**Interfaces:**
- Consumes:
  - Task 1 (`upsertBlock`), Tasks 2–9 and 11
  - Plan 0: `Adapter.installSteps`, `InstallContext` (with `packageManager` and `plannedFiles`), `PlatformConfig`, `Config` (with `packageDir`), `parseConfig`, `STANDARD_TOKENS`, `StandardToken`, `STANDARD_GROUPS` and `StandardGroup` (`src/core/standard-tokens.ts`), `markdownInline`
  - Plan 1: `loadTokenSource`, `RESOLVER_PATH`
  - Plan 2: `templates/specs/component.md` and `pattern.md`
- Produces:

```ts
// foundations.ts
export const FOUNDATIONS = ['color', 'typography', 'spacing', 'motion', 'elevation', 'accessibility', 'i18n'] as const;   // spec §6.1
export type Foundation = (typeof FOUNDATIONS)[number];
export const FOUNDATION_PREFIXES: Record<Foundation, readonly string[]>;   // token-name prefixes each file lists (below)
export function standardTokensFor(f: Foundation, outputs: readonly Platform[]): StandardToken[];
export function standardGroupsFor(f: Foundation): StandardGroup[];   // the STANDARD_GROUPS whose prefix belongs to f
export async function foundationSteps(root: string, config: Config): Promise<ApplyStep[]>;   // project creates for each absent specs/foundations/<f>.md
// defaults.ts — proposed globs, from what exists on disk; Plans 4–6 own them and may correct them
export async function proposePlatformConfig(root: string, p: Platform, level: Level): Promise<PlatformConfig>;
// wire/product-facts.ts
export const PRODUCT_FACTS_MARKER = 'izzy-ds-product';
export function localeDirection(tag: string): 'ltr' | 'rtl';
export function productFactsBlock(config: Config): string;
// wire/wire.ts
export interface WireOptions { agents?: AgentId[]; platforms?: Platform[]; packageDir?: string }   // packageDir: config's when one exists, else this, else '.'
export async function planWire(root: string, command: 'init' | 'adopt', opts: WireOptions, deps: { adapters: readonly Adapter[] }): Promise<Plan>;
// setup.ts
export interface SetupOptions {
  mode: 'init' | 'adopt'; role: Config['role']; locales: string[]; sourceLocale: string; a11y: 'AA' | 'AAA';
  prefix?: string; owners?: string[]; home?: string; outputs?: Platform[]; agents?: AgentId[]; platforms?: Platform[];
  packageDir?: string;   // written to config.packageDir; default '.'
}
export async function planSetup(root: string, opts: SetupOptions, deps: { adapters: readonly Adapter[]; git?: GitRunner }): Promise<Plan>;
export async function plannedContents(root: string, steps: readonly ApplyStep[]): Promise<Map<string, string>>;   // fills Plan 0's InstallContext.plannedFiles
```

- **`planWire`** covers spec §9.1 step 2. It calls `detectPackageManager(root, packageDir)`, which sets `plan.packageManager` and `plan.packageDir` (its errors become `PlanError('invalid')` and return code 2), then plans these steps in order:
  1. `impeccableInstall`
  2. `skillSteps`
  3. `agentsSteps`
  4. `gitignoreStep`
  5. `devDependencyStep(<packageDir>/package.json text, kitVersion(), packageDir)`
  6. `installStep(pm, packageDir)`

  Its `hooks` are impeccable's listings. Agents default to those detected, or `['claude-code','codex']` when none is found. Its `next` lines:
  - `Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.`
  - `Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run npx izzy-ds init --page for the developer to approve.`
  - `Then run npx izzy-ds init --scaffold … (see the izzy-ds skill's init playbook).` When `packageDir` isn't `.`, the line reads `npx izzy-ds init --scaffold --package-dir <dir> …`.
- **`planSetup`** covers spec §9.1 step 4 and §9.2. In a home or `both` repo it requires `PRODUCT.md`, or throws `PlanError('invalid')`: `run /impeccable init first`. A consumer gets its PRODUCT.md from `sync`. It calls `detectPackageManager(root, opts.packageDir ?? '.')` (errors return 2), which sets `plan.packageManager` and `plan.packageDir`. Then it plans:
  1. A `create` for `.izzy-ds/config.json`, built through `parseConfig`:
     - Every scope is `strict` for `init` and `observe` for `adopt`.
     - `packageDir` is `opts.packageDir ?? '.'`.
     - `prefix` defaults to the `<packageDir>/package.json` name without its scope, lowercased, with non-alphanumerics removed.
     - `platforms` come from `proposePlatformConfig`.
     - `outputs` is `[]` for a consumer. For home and both it is the built platforms plus `--outputs` (Plan 0 requires `outputs` ⊇ `platforms`).
  2. For home and both, the token source:
     - If `RESOLVER_PATH` exists, add `expectedTestFile` and `contrastFile` only where they're absent. They're built from `loadTokenSource(root).set`, pinning each matching semantic colour's resolved DTCG value in every permutation.
     - Otherwise, `writeTokenSource` on an approved `PROPOSAL_PATH`.
     - With neither, it throws with guidance.

     For a consumer, this step is instead the `create`s and `delete`s of `syncSteps` from `fetchHomeArtifact(parseHomeSpec(home))`: the mirror under `.izzy-ds/home/**` and the root copies. They come before the adapters so that step 4 sees them in `plannedFiles`. The rest of `syncSteps` is step 9.
  3. Kit copies of `templates/specs/component.md` and `pattern.md` at `.izzy-ds/templates/specs/`, with `source` `templates/specs/<file>`. For home and both, also `foundationSteps(root, config)`: the foundations scaffold below.
  4. Every adapter's `installSteps({ root, config, mode, packageManager: pm, plannedFiles })` for the chosen platforms, `pm` being the detected package manager (Plan 0's `InstallContext.packageManager`).
     - `plannedFiles` (Plan 0's `InstallContext.plannedFiles`) is `plannedContents(root, <every step planned before this adapter>)`. It is recomputed for each adapter, so it also holds earlier adapters' steps. It includes step 2's files: a home's `tokens/**` from an approved proposal, or a consumer's mirror under `.izzy-ds/home/**`. So Plan 5's iOS installer can read the planned resolver or brand index during `init --scaffold` and `adopt --home` before either is on disk.
     - Their `set-platform-config` patches are folded into step 1's config contents, through `mergePlatformPatch` and the adapter's `optionsSchema`, so the diff shows one finished config.
     - Their other steps are kept in order.
     - A thrown error, such as Plan 5's `IosInstallError`, becomes `PlanError('invalid')` with the message `<platform>: <message>`, and the command returns 2 with that line.
  5. `ciWorkflowStep(pm, packageDir)`, the core workflow. The adapters' steps carry their platform workflows, which use `ciInstallSteps(pm, packageDir)` (Task 6) for the install.
  6. `OWNERS_PATH`, when `owners` is given.
  7. A `hookConfigStep(agent, current, packageDir)` for each of `claude-code` and `codex`, with its `izzyHookListing(agent, packageDir)` in `hooks`.
  8. For home and both, the `PRODUCT_FACTS_MARKER` block in `PRODUCT.md`.
  9. For a consumer, the rest of step 2's `syncSteps`: the `home` pin `integrate` on `.izzy-ds/config.json` and the CODEOWNERS block.
  10. For home and both, the `run` step `['izzy-ds','build']`, which writes the outputs, DESIGN.md frontmatter, sidecar, index, CODEOWNERS block and artifact.

  Its `next` lines:
  - For home and both only: `Draft the decisions in specs/foundations/*.md (color, typography, spacing, motion, elevation, accessibility, i18n) with the developer. Each file names the standard tokens it covers; their values are designed with the developer, never filled in by izzy-ds.`
  - `Ask the developer to run npx izzy-ds trust in a terminal.`
  - `In Codex, open /hooks and approve the izzy-ds and impeccable hooks.`
  - `Turn on "Require review from Code Owners" in branch protection, so CODEOWNERS can block a merge (otherwise it only requests reviewers).`
  - `Build Button through the full loop on every platform (new-component playbook).`
- **`plannedContents`** replays the given steps in order into a map of repo-relative path → contents, the result each step would leave:
  - a `create` gives its `contents`, and an `integrate` its `after`
  - a `managed-block` gives `upsertBlock(<the map's text for the path, else its disk text, else ''>, path, marker, block)`. A `BlockError` leaves the path out, and `finalizePlan` reports that conflict.
  - `delete`, `run` and `set-platform-config` add nothing. Only a managed block's host file is read from disk.
- **The foundations scaffold** (spec §6.1, §9.1 step 4) names Plan 0's standard tokens and never carries a value:
  - `foundationSteps` plans a project-owned `create` of `specs/foundations/<f>.md` for each foundation whose file is absent; an existing file is left out of the plan, not reported as a conflict.
  - Each file is `templates/foundations/<f>.md` with its line `<!-- izzy-ds:standard-tokens -->` replaced by one line per `standardTokensFor(f, config.outputs)` entry: ``- `<name>` (<type>, required|optional): <markdownInline(purpose)>``. With no entries, the line reads `No standard tokens for this foundation; list the project's own here.`
  - Groups are listed in prose only, never as entry lines. When `standardGroupsFor(f)` is non-empty, one sentence follows the entries: ``Open groups, where any one more segment is a standard name: `<prefix>.*`, `<prefix>.*`.`` For spacing that is `space.inline.*`, `space.stack.*` and `space.inset.*`.
  - The templates hold a title and a `## Decisions` section that says the decisions are written with the developer. They hold no values, so the values are left for the design step.
  - `FOUNDATION_PREFIXES` decides where each standard name and each group prefix goes, by whole-segment prefix: color `['color']`, typography `['typography']`, spacing `['space', 'radius', 'size.control', 'size.nav']`, motion `['motion']`, elevation `[]`, accessibility `['focus', 'size.target']`, i18n `[]`. A name goes to the first foundation in `FOUNDATIONS` order whose prefix matches, so `color.focus.ring` is listed under color.
  - `standardTokensFor` keeps `size.target.<p>` only for `p` in `outputs` (Plan 0's rule).
- **`proposePlatformConfig`** proposes only globs that match existing files (`fs.promises.glob`). `generated` is `['dist/**']`, and `gaps` is `[]`.
  - **web:**
    - `source`: `['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}']`
    - `components`: `['src/components/**/*.{tsx,jsx,vue,svelte,astro}']`
    - `galleries`: `['src/**/<component>.stories.{ts,tsx,js,jsx}']`, only when `.storybook/` exists
    - `translations`: whichever of `src/i18n/**/*.json`, `src/locales/**/*.json`, `locales/**/*.json` and `public/locales/**/*.json` match
  - **ios:** `source` `['**/*.swift']`; `translations` `['**/*.xcstrings']`.
  - **android:** `source` `['**/src/main/**/*.kt']`; `translations` `['**/src/main/res/values*/strings.xml']`.
  - Every other glob is `[]`.
- **The product-facts block** (spec §4.1):

```markdown
izzy-ds settings, generated from `.izzy-ds/config.json` (change them there):

- Accessibility: WCAG 2.2 <AA|AAA>
- Locales: <locales joined by ', '> (source: <sourceLocale>)
- Right-to-left locales: <rtl tags joined by ', ', or 'none'>
```

- `localeDirection` uses `Intl.Locale.prototype.getTextInfo()` when it exists, and the `textInfo` getter otherwise. On Node 22.23.0, `new Intl.Locale('ar').textInfo` is `{ direction: 'rtl' }`, and `getTextInfo` is undefined.
- **CLI:**
  - `init [--agents a,b] [--platforms p,q] [--package-dir <dir>]` calls `planWire`.
  - `init --scaffold --role <home|consumer|both> --locales <l,…> --source-locale <l> --a11y <AA|AAA> [--prefix] [--owners] [--home <url>#<ref>] [--outputs] [--package-dir <dir>]` calls `planSetup` with `mode: 'init'`.
  - `init --page` renders `PAGE_PATH` from `PROPOSAL_PATH`, with `detectPlatforms` (Task 4) as the page's platforms.
  - A planning run prints `Plan written to .izzy-ds/plan.json (<n> steps, <m> conflicts). Show .izzy-ds/plan.diff to the developer; after approval run npx izzy-ds apply.` and returns 0. A missing required flag returns 2, naming the flag.

- [ ] **Step 1: Write the failing tests**

All use `stubAdapter`, a fake `GitRunner`, `fakeIO`, and Plan 1's `copyFixture('basic')` where a token source is needed.
- `planWire`:
  - its steps are in the order above, and the first is the exact impeccable `run`
  - `hooks` has 5 entries for claude and codex, and `next` has the three lines
  - with `pnpm-lock.yaml` and a `packageManager` field, the last step is `['pnpm','install']`
  - with `--package-dir web` and only `web/package-lock.json`, the devDependency step is on `web/package.json`, the last step is `['npm','--prefix','web','install']`, and `plan.packageDir` is `'web'`
  - a repo with no lockfile returns 2, with the no-lockfile message
- `planSetup` with `mode: 'init'`, role `both`, on the fixture source:
  - the config is created with every scope `strict` and `outputs` equal to the built platforms
  - `tokens/tests/core.json` and `tokens/contrast.json` aren't planned, because the fixture has them
  - the two templates (each with its `source`), the stub's install steps, the core workflow, the owners file, both hook configs and the product-facts block are all present
  - the stub's `installSteps` receives `packageManager: 'npm'` for a `package-lock.json` repo
  - the seven `specs/foundations/*.md` are planned as project `create`s. `color.md` lists every `color.*` `STANDARD_TOKENS` name, each standard name appears in exactly one file, and `elevation.md` has the no-standard-tokens line. Each `STANDARD_GROUPS` prefix appears as `<prefix>.*` in exactly one file's open-groups sentence and on no `- ` entry line, so `spacing.md` names `space.inline.*` and `motion.md` names `motion.duration.*`. With `outputs: ['web']`, `accessibility.md` lists `size.target.web` and not `size.target.ios`. A pre-existing `specs/foundations/color.md` stays out of the plan, and a consumer gets no foundations steps
  - with `packageDir: 'web'`, the created config has `"packageDir": "web"`
  - a stub `set-platform-config` patch with `translations: ['src/locales/*.json']` appears in the created config, not as a separate step
  - a stub `installSteps` that throws `new Error('no Xcode project found')` for `ios` makes `initCommand` return 2, with stderr `ios: no Xcode project found`
  - the last step is `['izzy-ds','build']`
- With `mode: 'adopt'`, every level is `observe`.
- With no tokens and no proposal, it throws with the guidance message. With an approved proposal, it plans the files from `writeTokenSource`.
- A consumer with `--home <fixture>#izzy-ds-home@0.1.0` and no `PRODUCT.md` plans the mirror, the root copies and the pin, with `outputs: []`, no product-facts block and no `build` run. The mirror's `create`s come before the stub's install steps, and the pin `integrate` after them.
- Planned files reach the adapters before they exist on disk. A stub `installSteps` records `ctx.plannedFiles` and whether each path it looks up exists on disk while it runs:
  - with an approved proposal and no `tokens/`, `plannedFiles.get(RESOLVER_PATH)` equals the resolver contents `writeTokenSource` plans, and `tokens/izzy-ds.resolver.json` is absent on disk
  - for the consumer above, `plannedFiles.get('.izzy-ds/home/dist/registry.json')` equals the fixture home's registry text, and the file is absent on disk
  - with two stub adapters, the second one's `plannedFiles` holds the first one's `create`
- `plannedContents` over a `create`, an `integrate` and a `managed-block` on an existing `AGENTS.md` maps them to the `contents`, the `after`, and the file's text with the block inserted. A `managed-block` over unbalanced markers is left out.
- `proposePlatformConfig('web')` on a repo with `src/locales/en.json` and no `.storybook/` gives `translations: ['src/locales/**/*.json']` and `galleries: []`.
- `localeDirection` gives `ar` and `he` as `rtl`, and `fr` as `ltr`. The product-facts block for `['en','fr','ar']` reads `Right-to-left locales: ar`.
- Applying the wire plan twice with a fake runner gives `'already-applied'` the second time.
- `initCommand` with `--scaffold` and no `--locales` returns 2, and its stderr names `--locales`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/init.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli templates/foundations test/lifecycle
git commit -m "feat(lifecycle): izzy-ds init wires agents and plans the project setup"
```

### Task 13: `izzy-ds adopt` — scan, propose, import, consumer setup and lowering levels (after Plan 2 Task 8)

**Files:**
- Create: `src/lifecycle/adopt/levels.ts`, `src/cli/commands/adopt.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/adopt.test.ts`

**Interfaces:**
- Consumes: Tasks 10–12; `LevelChange`, `Scope`, `Level` (Plan 0); `REASON` (Plan 2 `src/check/baseline.ts`).
- Produces:

```ts
export async function planLevelChange(root: string, change: { scope: Scope; to: Level; reason?: string; date: string }): Promise<Plan>;
```

- Each phase is one flag, and two phase flags return 2:
  - `adopt` alone: `runScan`, writes only `REPORT_PATH`, and prints `Read .izzy-ds/adoption-report.md, then run npx izzy-ds adopt --propose` (spec §9.2 step 1).
  - `adopt --wire [--agents] [--platforms] [--package-dir]`: `planWire(root, 'adopt', …)`.
  - `adopt --propose`: `runScan`, then `clusterValues`, then `mergeProposal` with any existing proposal. It writes `PROPOSAL_PATH` and `PAGE_PATH` (rendered with `scan.platforms`, so the unmapped required names cover only those platforms' `size.target.<p>`) and prints the page's absolute path.
  - `adopt --import <the scaffold flags>`: `planSetup` with `mode: 'adopt'`.
  - `adopt --home <url>#<ref> <flags>`: the same with role `consumer`.
  - `adopt --level <scope>=<level> [--reason]`: `planLevelChange`.
- `planLevelChange` makes one `integrate` on config.json. It changes the level and appends `{ scope, from, to, reason, date }` to `levelChanges`.
  - Lowering requires a `reason` matching Plan 2's `REASON`, `<who decided>: <why>` (spec §7.1).
  - The same level gives an empty plan.
  - Raising throws `PlanError('invalid')`: `raising a level needs the readiness check (Task 23)`. Task 23 replaces this.

- [ ] **Step 1: Write the failing tests**

- `adopt` with no flags writes only `REPORT_PATH`, and every other file is unchanged.
- `--propose` writes the proposal and the page. After a name is approved in the JSON, running it again keeps that name.
- `--import` plans the config at `observe`.
- `--level ios=observe --reason "Sergey: emulator job flaky this week"`, on a platform at `baseline`, plans exactly the level change and the `levelChanges` diff. The reason is a test input.
- No `--reason`, or `--reason "because"`, returns 2.
- `--level ios=strict` returns 2 with the Task 23 message.
- Two phase flags return 2.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/adopt.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/adopt.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt src/cli test/lifecycle/adopt.test.ts
git commit -m "feat(lifecycle): izzy-ds adopt phases and recorded level changes"
```

### Task 14: `izzy-ds update`

**Files:**
- Create: `src/lifecycle/update.ts`, `src/cli/commands/update.ts`
- Modify: `src/cli/program.ts`, `package.json` (`semver` 7.8.5; dev `@types/semver` 7.8.0)
- Test: `test/lifecycle/update.test.ts`

**Interfaces:**
- Consumes: Tasks 2–7 and 12; `loadCompat`.
- Produces: `export async function planUpdate(root: string, deps: { adapters: readonly Adapter[] }): Promise<Plan>;`

- **Rules** (spec §9.3, §9.5, §12):
  - If `semver.lt(kitVersion(), manifest.kit)`, throw `PlanError('invalid')`: `installed izzy-ds <a> is older than the one that set up this repo (<b>)`.
  - Rebuild every kit artifact from the current config:
    - skill copies, for agents whose `SKILL_DIRS` are in the manifest
    - the spec-template copies
    - the AGENTS, CLAUDE, `.gitignore` and product-facts blocks
    - the CI workflow
    - hook entries, for the `HOOK_HOSTS` files that exist
    - each adapter's `installSteps` with `mode: 'adopt'`, the detected `packageManager`, and `plannedFiles` from `plannedContents` (Task 12) over the steps planned before it, keeping only kit `create`s, `managed-block`s, `integrate`s on `DEPENDENCY_MANIFESTS`, and `run`s that pass the allowlist
  - Other integration edits, including `set-platform-config`, are dropped with the note `already applied at setup; update never re-applies integration edits`. The config is the team's after setup.
  - A manifest file that is no longer produced gets a `delete`.
  - When `installedImpeccableVersion(root)` differs from compat, add the impeccable `run` and its listings.
  - When `<packageDir>/package.json` changes, add `installStep(pm, config.packageDir)` for the package manager `detectPackageManager(root, config.packageDir)` finds. `update`'s dependency edits are the `package.json` integrates, and the lockfile follows through that install.
  - An unchanged repo gets a plan with no steps and the note `up to date`.

- [ ] **Step 1: Write the failing tests**

Set up a repo with Task 12's plans applied (fake runner), and change a template in a fixture package root. Then:
- An unmodified kit file is replaced.
- A locally edited kit file becomes a conflict, and its bytes are unchanged.
- A removed template gets a `delete`.
- An adapter integrate on `project.pbxproj` is dropped with the note.
- A compat bump of a tool listed in `package.json` plans the `package.json` integrate and `PM_COMMANDS[pm].install`, checked once for an npm repo and once for a pnpm repo.
- An older running version throws.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/update.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/update.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/update.ts src/cli test/lifecycle/update.test.ts package.json package-lock.json
git commit -m "feat(lifecycle): izzy-ds update for kit files and pinned dependencies"
```

### Task 15: `izzy-ds migrate`

**Files:**
- Create: `src/lifecycle/migrate.ts`, `src/cli/commands/migrate.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/migrate.test.ts`

**Interfaces:**
- Consumes: `SPEC_FORMATS` (Plan 2 `src/spec/parse.ts`).
- Produces:

```ts
export interface Migration { file: 'config' | 'spec'; from: number; to: number; apply(text: string): string }
export const MIGRATIONS: Migration[] = [];                     // no format change exists yet at @1
export const CURRENT_FORMATS = { config: 1, spec: 1 } as const;
export async function planMigrate(root: string, opts?: { migrations?: Migration[]; current?: { config: number; spec: number } }): Promise<Plan>;
```

- Versions come from the config `version` and from the spec frontmatter `spec: izzy-ds/(component|pattern)@<n>`. That is the format Plan 2's parser refuses with `run izzy-ds migrate`.
- Migrations chain from a file's version to the current one, as one `integrate` per file. Any change adds `['izzy-ds','build']` for home and both.
- A file newer than current throws `made by a newer izzy-ds (<file>@<n>)`.

- [ ] **Step 1: Write the failing tests**

- With a test-only migration `{ file: 'config', from: 1, to: 2 }` and `current.config: 2`, the plan is exactly one config integrate plus `build`.
- With no migrations, the plan is empty.
- A spec at `@3` throws.
- The integrate passes `assertAllowed('migrate', …)`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/migrate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/migrate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/migrate.ts src/cli test/lifecycle/migrate.test.ts
git commit -m "feat(lifecycle): izzy-ds migrate for schema-bearing files"
```

### Task 16: `izzy-ds remove`

**Files:**
- Create: `src/lifecycle/remove.ts`, `src/cli/commands/remove.ts`
- Modify: `src/cli/program.ts`, `src/lifecycle/plan/apply.ts` (finishing a `remove`)
- Test: `test/lifecycle/remove.test.ts`

**Interfaces:**
- Produces: `export async function planRemove(root: string): Promise<Plan>;`

- **Steps, in order** (spec §9.5):
  1. Journal edits, newest entry first, with each entry's edits in reverse order. Edits to `.izzy-ds/config.json` are skipped, because the config is project-owned and stays, with the note `config.json kept`:
     - When the current content equals the edit's `after`, plan its exact inverse.
     - Otherwise, when its `reverse` still applies (a json-unset whose value still matches, or a json-hook-strip), plan that result.
     - Otherwise it's a conflict: `changed since izzy-ds edited it; not reverted`.
  2. A `delete` for every `manifest.files` entry, at its recorded digest.
  3. An empty `managed-block` for every `manifest.blocks` key, and for the CODEOWNERS block.
  4. `installStep(pm, config.packageDir)`, when `<packageDir>/package.json` is reverted.
- Notes:
  - `detached (kept as project files): <generated paths>`
  - `DESIGN.md and .impeccable/design.json stay as they are`
  - `impeccable stays installed; it was installed with <command>`
- After a successful `remove`, `applyPlan` deletes `JOURNAL_PATH` and `MANIFEST_PATH` with `removeFileSafe`, instead of appending an entry.

- [ ] **Step 1: Write the failing tests**

- Apply Task 12's plans, then plan and apply `remove`:
  - `readTree` equals the original tree plus the project-owned files setup created (config, tokens, `PRODUCT.md` outside its block) and the detached generated outputs.
  - These are gone: `.izzy-ds/journal.json`, `.izzy-ds/manifest.json`, the skill dirs, `izzy-ds` in `package.json`, and the izzy-ds hook entries.
- An unrelated `devDependency` added later still lets `izzy-ds` be removed, through the json-unset reversal.
- A hand-edited gallery entry line in a project file becomes a conflict, and the file is unchanged.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/remove.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli test/lifecycle/remove.test.ts
git commit -m "feat(lifecycle): izzy-ds remove reverses journaled edits and detaches outputs"
```

### Task 17: The trust store, native executables and `izzy-ds trust`

**Files:**
- Create: `src/lifecycle/trust/store.ts`, `src/lifecycle/trust/kit-integrity.ts`, `src/cli/commands/trust.ts`
- Modify: `src/cli/program.ts`, `src/check/core-checks.ts` (append `kitIntegrityCheck`)
- Test: `test/lifecycle/trust.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3; from Plan 0: `NativeManifest`, `CoreCheck`, `Config`, `loadConfig`; `loadNativeManifest`, `NativeIntegrityError` (`src/core/native.ts`); `trustExecutables`, `TrustedExecutable`, `TrustExecutableResolver` (`src/core/trust-executables.ts`); `packageRoot` (`src/core/package-root.ts`). Plans 5 and 6 append their resolvers to Plan 0's `trustExecutables` (Plan 5: the SwiftLint binary; Plan 6: every cached detekt and compose-rules JAR of both engines), and call Plan 0's `verifiedNativePath`; this task defines neither.
- Produces:

```ts
// trust/store.ts
export interface TrustSnapshot {
  repo: string; kitVersion: string;
  packageDigest: string;                        // sha256 over sorted (relpath, sha256) pairs of the installed package's own files (below)
  configDigests: Record<string, string | null>; // .izzy-ds/config.json, .izzy-ds/manifest.json, every manifest file, every block (blockKey)
  native: Record<string, string>;               // NativeManifest entries, each verified against the file on disk
  executables: Record<string, string | null>;   // absolute path → sha256 (null = absent), for every path Plan 0's trustExecutables resolvers return
}
export interface TrustRecord extends TrustSnapshot { trustedAt: string }
export interface TrustStatus { trusted: boolean; reasons: string[] }   // one reason per changed item
export function trustFilePath(env?: NodeJS.ProcessEnv): string;
export async function computeTrustSnapshot(root: string, pkgRoot?: string): Promise<TrustSnapshot>;   // pkgRoot default: <root>/<config.packageDir>/node_modules/izzy-ds
export async function verifyTrust(root: string, env?: NodeJS.ProcessEnv): Promise<TrustStatus>;
export async function recordTrust(snapshot: TrustSnapshot, date: string, env?: NodeJS.ProcessEnv): Promise<void>;
export async function revokeTrust(root: string, env?: NodeJS.ProcessEnv): Promise<void>;
export async function pinnedInstallProblem(root: string, pkgRoot?: string): Promise<string | null>;
// trust/kit-integrity.ts
export const kitIntegrityCheck: CoreCheck;   // stage 'freshness'
```

- **`trustFilePath`** sits outside every repo (spec §9.6). It is `$XDG_CONFIG_HOME/izzy-ds/trust.json`, else `~/.config/izzy-ds/trust.json`, or `%APPDATA%\izzy-ds\trust.json` on Windows.
  - The directory is created with mode `0700`, and the file is written with `writeFileSafe(dir, 'trust.json', …)`, then `chmod 0600`. On Windows the modes are a no-op, and the per-user `%APPDATA%` ACL applies.
  - The file maps each repo's realpath to its `TrustRecord`.
- **The package digest works with any package manager.** It covers the installed package's own files: `package.json`, `dist/**`, `native-dist/**`, `skills/**`, `templates/**` and `compat.json`. They are read under `realpath(<root>/<config.packageDir>/node_modules/izzy-ds)`, the path every supported install layout provides: npm, pnpm's symlink, Yarn classic, and Yarn Berry's `node-modules` and `pnpm` linkers (Task 4). No lockfile entry is read.
- **Cached executables:** each path returned by Plan 0's `trustExecutables` resolvers is digested. When the resolver gives `expected`, a different digest is never recorded: `trust` refuses, and `verifyTrust` reports `<path> doesn't match its pinned digest`. Plan 6's `expected` values come from `native-dist/android/external-tools.json`, which the package's native manifest covers. An absent file is recorded as `null`, and fetching it later changes the snapshot, so the developer re-trusts after `izzy-ds tools fetch`.
- **`pinnedInstallProblem`** returns a reason, or `null` when both of these hold:
  - `realpath(packageRoot())` (Plan 0) equals `realpath(<root>/<config.packageDir>/node_modules/izzy-ds)`
  - `<config.packageDir>/package.json` `devDependencies["izzy-ds"]` is an exact version (`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`) and equals the installed `package.json` version
- **Native digests:** the approved digests come only from the installed package's `native-dist/manifest.json`, read with Plan 0's `loadNativeManifest`, which npm provenance ties to the release workflow (Task 20). They never come from a file in the repo.
- **`kitIntegrityCheck`** (spec §9.6: CI verifies the repo's kit-managed copies against the published digests) reads `manifest.files`. Each entry's `source` is the Plan 0 `create.source` that the adapter or this plan set on the kit file (for example Plan 5's IzzyDSTestKit files and Plan 6's Android kit), recorded at apply (Task 3). So `source` names the package file the copy came from.
  - When `source` is a key of the installed package's `NativeManifest` (`loadNativeManifest(packageRoot())`), the repo copy's sha256 must equal that digest. A mismatch is an `error` unit naming the path and its `source`.
  - Entries whose `source` is `null` or not in the native manifest aren't checked here; `doctor` reports them as locally modified kit files (Task 22).
  - It returns one unit, `core:freshness:kit-integrity`.
- **CLI:**
  - `trust` prints the snapshot and what differs from the stored record. It then requires `process.stdin.isTTY` and a typed `trust`. Without a TTY it returns 2: `izzy-ds trust must be run by the developer in a terminal`.
  - `--status` needs no TTY. It prints `verifyTrust` and returns 0 when trusted, 1 when not.
  - `--revoke` removes the record.

- [ ] **Step 1: Write the failing tests**

Point `XDG_CONFIG_HOME` at a temp dir. The fixture package root is a temp copy with a fake `native-dist/` holding labelled test-input bytes.
- After `recordTrust(computeTrustSnapshot(…))`, `verifyTrust` is `{ trusted: true, reasons: [] }`.
- `trusted: false`, with a reason naming the item, after any of these changes (Review Focus 5):
  - one byte of a native file
  - one byte of the installed `dist/cli/index.js`, the same for an npm layout, a pnpm symlinked one (it creates a real symlink, so `it.skipIf(process.platform === 'win32')`), and a config with `packageDir: 'web'` whose package sits at `web/node_modules/izzy-ds`
  - the installed version
  - `.izzy-ds/config.json`
  - a managed block's content
- A test resolver is pushed into Plan 0's `trustExecutables` (removed in `afterEach`) and returns a temp test-input file:
  - changing one byte of the file gives `trusted: false`, with the path in the reason
  - with `expected` set to a different digest, `trust` refuses before writing anything
  - a file absent at trust time and fetched later gives `trusted: false`
- Editing `AGENTS.md` outside the block keeps the repo trusted.
- An untrusted repo gives `not trusted on this machine`.
- `pinnedInstallProblem` reports `izzy-ds must be pinned to an exact version` for `^0.1.0`, and `not the project's installed izzy-ds` for another package root. With `packageDir: 'web'` it reads `web/package.json` and `web/node_modules/izzy-ds`, and returns `null` when both match.
- `trustCommand` with a non-TTY stdin returns 2 and leaves the trust file unchanged.
- The trust file's mode is `0600` (`it.skipIf(process.platform === 'win32')`).
- `kitIntegrityCheck`, with a manifest entry whose `source` is `native-dist/ios/IzzyDSTestKit/Package.swift` (a test input listed in the fixture package's native manifest): `error` naming the path when the repo copy differs from that digest, and `pass` when it matches. An entry with `source: null` and one whose `source` isn't in the native manifest are not checked.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/trust.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/trust.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/trust src/check/core-checks.ts src/cli test/lifecycle/trust.test.ts
git commit -m "feat(lifecycle): per-machine trust store covering config, package and native executables"
```

### Task 18: The `izzy-ds` skill and its playbooks (after Plans 1–2 merge)

**Files:**
- Create: `skills/izzy-ds/SKILL.md`, `skills/izzy-ds/playbooks/init.md`, `adopt.md`, `new-component.md`, `token-change.md`, `migration-wave.md`, `skills/izzy-ds/reference/proposal.md`
- Test: `test/repo/skill.test.ts`

**Interfaces:**
- Consumes: every command `buildProgram()` registers (Plans 1–3).
- Produces: the skill folder. `skillSteps` copies it (Task 5), the npm package ships it (Plan 0 `files`), and `npx skills add` and the plugin find it (Task 19).

- **Frontmatter**, checked against agentskills.io: `name` is 1–64 characters of `[a-z0-9-]` with no `--` and matches the folder, and `description` is 1–1024 characters.

```yaml
---
name: izzy-ds
description: Set up and run izzy-ds, the kit that makes a team's own design system enforceable for AI agents on web, SwiftUI and Jetpack Compose. Use when installing izzy-ds in a new or existing project, adding or changing a component or token, syncing a design-system home repository, migrating raw values to tokens, or when an izzy-ds command, plan or hook message appears.
license: MIT
---
```

- **`SKILL.md` body**, under 500 lines, in this order:
  1. The CLI does the mechanical steps; you make the decisions with the developer.
  2. Hard rules:
     - Show `.izzy-ds/plan.diff`, including its hooks section, and get approval before `npx izzy-ds apply`.
     - Never run `izzy-ds trust`.
     - Never edit generated files, or `.izzy-ds/{baseline,journal,manifest}.json`.
     - Use exact versions.
     - Never invent content.
  3. Which playbook to use.
  4. A command table: `init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust`, `build`, `check` and `attest`.
- **Playbooks.** Each step names its exact command.
  - `init.md` (spec §9.1):
    1. `npx izzy-ds@<version> init`, show the diff, get approval, then `npx izzy-ds@<version> apply`.
    2. `/impeccable init`.
    3. Set up the brand through impeccable new-work or an existing brand file, into `.izzy-ds/adoption/proposal.json` per `reference/proposal.md`. Map every appearance the product has. One is enough, and every mapped appearance must name the same tokens.
    4. `npx izzy-ds init --page`; the developer approves on the page.
    5. `npx izzy-ds init --scaffold …`, then apply.
    6. Draft the foundations specs with the developer.
    7. Take Button through new-component on every platform.
    8. Trust, Codex `/hooks`, and branch protection.

    In a consumer repository, skip steps 2–4 and 6: PRODUCT.md, DESIGN.md, tokens and foundations come from the home. Run `npx izzy-ds init --scaffold --role consumer --home <url>#<ref> …` instead.
  - `adopt.md` (spec §9.2):
    1. Scan, then `--wire`, then apply.
    2. `--propose`. Name the clusters with the developer on the page, map each appearance, and set `approved`.
    3. `--import`, then apply.
    4. `npx izzy-ds adopt --baseline --reason "<who>: <why>"`, then apply.
    5. Draft specs from existing components only.
    6. Migrate in waves.
  - `new-component.md` (spec §6, §7.6):
    1. Copy the spec from `.izzy-ds/templates/specs/component.md`.
    2. Implement it per platform.
    3. `npx izzy-ds check`.
    4. impeccable `harden`, then `audit` or `audit.native`, then `polish`, then a final audit.
    5. `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit polish audit --p0 <n> --p1 <n>`, with `audit.native` for iOS and Android (Plan 2 Task 13). Draft specs need no attestation.
  - `token-change.md` (spec §9.4):
    - In the home: edit `tokens/` with the reason, then `npx izzy-ds build`, `npx izzy-ds check`, a PR, and the tag `izzy-ds-home@<semver>`.
    - In a consumer: `npx izzy-ds sync --ref izzy-ds-home@<semver>`, apply, `npx izzy-ds check`, and a PR.
  - `migration-wave.md` (spec §9.2 step 5): one file set per PR, then `npx izzy-ds check --update-baseline`. When ready, `npx izzy-ds adopt --level <platform>=strict`.
- **`reference/proposal.md`** documents `Proposal` field by field, matching Task 11's types.

- [ ] **Step 1: Write the failing test**

`skill.test.ts`:
- The frontmatter parses and meets the limits above, and `SKILL.md` has fewer than 500 lines.
- Every `npx izzy-ds <cmd>` in the skill folder names a command that `buildProgram()` registers, and every `--flag` after it on the same line is one of that command's options.
- No file contains `@latest`.
- `reference/proposal.md` names every key of `Proposal` and `ProposalCluster`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/skill.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the skill files**

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run test/repo/skill.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add skills test/repo/skill.test.ts
git commit -m "feat(skill): izzy-ds skill with init, adopt, component, token and wave playbooks"
```

### Task 19: The Claude Code plugin marketplace and skill discovery

**Files:**
- Create: `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json`, `hooks/hooks.json`
- Modify: `.github/workflows/ci.yml` (add a `plugin` job)
- Test: `test/repo/plugin.test.ts`

**Interfaces:**
- Consumes: `pluginHooksJson()` (Task 5).

- **`marketplace.json`.** The marketplace reference (verified) says `name`, `owner` and `plugins` are required, `"./"` is a valid relative source for the marketplace root, and `allowCrossMarketplaceDependenciesOn` goes in the root marketplace.

```json
{
  "name": "izzy-ds",
  "description": "izzy-ds: make your own design system enforceable for AI coding agents",
  "owner": { "name": "IZZY Agency" },
  "allowCrossMarketplaceDependenciesOn": ["impeccable"],
  "plugins": [{ "name": "izzy-ds", "source": "./", "description": "The izzy-ds skill and the Swift/Kotlin edit-tier hook" }]
}
```

- **`plugin.json`:**
  - `name` `izzy-ds`
  - `version` equal to `package.json`
  - a `description`, `author` `{ "name": "IZZY Agency" }`, `license` `MIT` and `repository` `https://github.com/IZZY-Agency/izzy-ds`
  - `"dependencies": [{ "name": "impeccable", "marketplace": "impeccable" }]`. impeccable's marketplace and plugin are both named `impeccable`, with source `./plugin`, per `pbakaus/impeccable` `.claude-plugin/marketplace.json`.
  - **No `version` on the dependency.** Constraints resolve against `<plugin>--v<version>` tags, and impeccable tags `skill-v*`. For a relative-path source, a version mismatch disables the dependent plugin, and impeccable's main branch already lists 4.7.1. The plugin therefore can't pin impeccable, so `doctor` reports a mismatch instead (spec §12).
  - **The version lives only in `plugin.json`.** An entry `version` as well raises a validate warning, which fails `--strict`.
- **`hooks/hooks.json`** is exactly `pluginHooksJson()`. The hook skips itself under `--source plugin` when the project hook exists (Task 21).
- **The `plugin` job in `ci.yml`:** `ubuntu-24.04`, `timeout-minutes: 10`, checkout with `persist-credentials: false`, setup-node, then `npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate . --strict`.
  - The validate command exits 0, 1 or 2.
  - With both manifests at the root, it validates both (Claude Code 2.1.289 and later).
- **Skill discovery,** verified in vercel-labs/skills `docs/creating-skills.md`: `skills/` is searched three levels deep, and plugin manifests also declare skills. `npx skills add IZZY-Agency/izzy-ds --skill izzy-ds` therefore finds `skills/izzy-ds`. This route tracks the repo, not a release (spec §12).

- [ ] **Step 1: Write the failing test**

`plugin.test.ts`:
- Both manifests parse.
- `plugin.json` `version` equals `package.json` `version`, and the marketplace entry has no `version`.
- `hooks/hooks.json` equals `pluginHooksJson()`.
- There is no `SKILL.md` at the repo root. The skills CLI's root-level locations (`skills/`, `skills/.curated/`, `skills/.experimental/`, `skills/.system/`, `.claude/skills/`, `.agents/skills/`) hold only `skills/izzy-ds/SKILL.md`, so `npx skills add` offers exactly one skill. Example repos under `examples/` are not root locations.
- There is no `CLAUDE.md` at the repo root. Validate warns on one in a plugin root, which fails `--strict`.
- Plan 0's hygiene test passes with the new `ci.yml` job.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo`
Expected: FAIL.

- [ ] **Step 3: Write the files and the CI job**

- [ ] **Step 4: Run the tests and the real validator**

Run: `npx vitest run test/repo && npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate . --strict`
Expected: PASS, and the last line reads `Validation passed`.

- [ ] **Step 5: Commit**

```bash
git add .claude-plugin hooks .github/workflows/ci.yml test/repo/plugin.test.ts
git commit -m "feat(dist): Claude Code plugin marketplace with impeccable dependency"
```

### Task 20: The release workflow, the native manifest and README install instructions

**Files:**
- Create: `.github/workflows/release.yml`, `scripts/write-native-manifest.mjs`, `scripts/check-release-version.mjs`, `docs/releasing.md`
- Modify: `README.md`
- Test: `test/repo/release.test.ts`

**Interfaces:**
- `scripts/write-native-manifest.mjs [--check]` is plain ESM, repo tooling outside `src/`, and follows the contract Plan 5 Task 4 states:
  - It writes `native-dist/manifest.json` as Plan 0's `NativeManifest`: `{ "version": 1, "files": { "native-dist/<rel>": "sha256:<hex>" } }`, with keys sorted, covering every file under `native-dist/` except the manifest itself.
  - `--check` exits 1 and lists each mismatch.
  - With no native files yet (0.1), it writes `{ version: 1, files: {} }`.
  - Plan 3 creates the script so that 0.1 can release; Plans 5–6 then modify it rather than create it.
- `scripts/check-release-version.mjs <tag>` exits 1 unless the tag is `v<version>`, and `<version>` matches `package.json`, `.claude-plugin/plugin.json` and the README's `npx izzy-ds@<version> init` line.

- `release.yml`, exactly:

```yaml
name: release
on:
  push:
    tags: ['v*']
permissions: {}
concurrency:
  group: release
  cancel-in-progress: false
jobs:
  verify:
    if: github.ref_type == 'tag' && github.ref_protected
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .nvmrc
          package-manager-cache: false
      - run: npm ci
      - run: node scripts/check-release-version.mjs "$GITHUB_REF_NAME"
      - run: npm run typecheck
      - run: npm test
  publish:
    needs: [verify]
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    environment: npm-release
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .nvmrc
          registry-url: 'https://registry.npmjs.org'
          package-manager-cache: false
      - run: npm ci
      - run: npm run build
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          pattern: native-*.tar
          merge-multiple: true
          path: native-staging
      - run: for f in native-staging/native-*.tar; do [ -e "$f" ] || continue; tar -xf "$f"; done
      - run: node scripts/write-native-manifest.mjs
      - run: node scripts/write-native-manifest.mjs --check
      - run: npm publish
```

- **The publish sequence is this task's, and Plans 5 and 6 don't change it.** In order: build the package, download every native artifact, unpack each into `native-dist/<platform>/`, write `native-dist/manifest.json`, check it, publish.
  - `actions/download-artifact` v8.0.2 is commit `9000827ccba6bdab643e8b6fd33ac0654aef8333` (checked with `gh api repos/actions/download-artifact/git/ref/tags/v8.0.2` on 2026-10-26; the same pin as Plans 5 and 6). A same-run download needs no token or extra permission. With `merge-multiple: true`, every matching artifact lands in `path`.
  - A pattern that matches nothing downloads zero artifacts and still succeeds: in v8.0.2's `src/download-artifact.ts` only the `name` and `artifact-ids` branches throw on no match, and the run ends with `Total of 0 artifact(s) downloaded`. The unpack loop skips the unexpanded glob. So 0.1, with no native jobs yet, publishes an empty manifest.
  - **Why tar.** download-artifact's README says zipped artifacts come back with every file at `644`, so an executable such as Plan 5's checker binary would lose its executable bit. Each platform job therefore uploads one tar, which keeps modes.
- **The contract for a native job (Plans 5 and 6 add exactly this, plus the job id in `publish.needs`):**
  - Job id `native-<platform>`, `needs: verify`, `permissions: { contents: read }`, a numeric `timeout-minutes`, checkout with `persist-credentials: false`, and no `id-token`, `environment` or `npm publish`.
  - It builds into `native-dist/<platform>/` only, then runs `tar -cf native-<platform>.tar native-dist/<platform>` from the repo root.
  - It uploads with `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` and `path: native-<platform>.tar`, `archive: false`, `if-no-files-found: error`. With `archive: false` the file name is the artifact name (upload-artifact v7.0.2 `action.yml`), which the publish job's `native-*.tar` pattern matches.
  - It never writes `native-dist/manifest.json`; only the publish job does.

- The facts behind it:
  - **npm's trusted-publishers docs:**
    - Trusted publishing needs npm 11.5.1 or later and Node 22.14.0 or later.
    - Provenance is automatic, with no `--provenance` flag, and the job needs `id-token: write`.
    - The docs' example sets `registry-url` and turns off package-manager caching in release builds.
  - **Node 24** bundles npm 11.19.1 (nodejs.org dist index, v24.22.1).
  - **GitHub's docs:**
    - `github.ref_protected` is true when branch protections or rulesets cover the triggering ref.
    - Once any permission is set, every unspecified one is `none`.
    - An environment's secrets become available only after its protection rules pass.
- Plans 5–6 add the `native-ios` and `native-android` jobs under the contract above and must keep this task's test passing. They don't edit the publish job's steps.
- **`docs/releasing.md`** is the owner checklist:
  1. Create the environment `npm-release`, with required reviewers, "Prevent self-review" turned on, and deployments limited to tags matching `v*`.
  2. Add a tag ruleset that protects `v*`.
  3. Publish the first release by hand from a clean checkout of its tag (spec §12). A trusted publisher can only be configured on a package that already exists.
  4. On npmjs.com, add the trusted publisher: owner `IZZY-Agency`, repo `izzy-ds`, workflow filename `release.yml`, environment `npm-release`. Its first publish must happen within 2 days.
  5. Set publishing access to "Require two-factor authentication and disallow tokens".
  6. For every release, bump the version in `package.json`, `.claude-plugin/plugin.json` and `README.md` together.
- **The README `## Install` section**, each line naming the exact current version:
  - `> Set up izzy-ds in this project: run \`npx izzy-ds@<version> init\` and follow its instructions.` (spec §9)
  - `npx skills add IZZY-Agency/izzy-ds --skill izzy-ds`, with a note that this route tracks the repo, not a pinned release
  - the plugin route: `claude plugin marketplace add pbakaus/impeccable`, then `claude plugin marketplace add IZZY-Agency/izzy-ds@v<version>`, then `claude plugin install izzy-ds@izzy-ds`. The `owner/repo@ref` pinning form was verified in the plugin CLI reference.
  - a `### Requirements` line: Node ≥ 22.20 on macOS, Linux or Windows. npm, pnpm or Yarn, with Yarn Berry on `nodeLinker: node-modules` or `pnpm`. pnpm and Yarn need an exact `packageManager` field. Bun isn't supported in 0.1.
  - Plan 0's credits line stays.
  - This section covers installation only. Plan 3 writes nothing about the example, so the example's CTA default (the contact pages https://izzy.agency/en/contact/ and https://izzy.agency/fr/contactez-nous/, a Claude call pending the owner's confirmation) is recorded where the example is documented.

- [ ] **Step 1: Write the failing tests**

`release.test.ts`:
- `release.yml` triggers only on `push` with `tags: ['v*']`, and its top-level `permissions` deep-equals `{}`.
- `id-token: write` appears only in `publish`, `publish.environment` is `'npm-release'`, and `verify.if` contains `github.ref_protected`.
- Every `uses:` is SHA-pinned, every checkout has `persist-credentials: false`, and every job has `timeout-minutes`. No step uses `cache: npm`.
- The publish job's steps are, in order: checkout, setup-node, `npm ci`, `npm run build`, `actions/download-artifact` with `pattern: native-*.tar`, `merge-multiple: true` and `path: native-staging`, the unpack loop, `node scripts/write-native-manifest.mjs`, `node scripts/write-native-manifest.mjs --check`, `npm publish`.
- Every job other than `verify` and `publish` (none in 0.1) meets the native-job contract: its id is `native-<platform>` and is listed in `publish.needs`, its `permissions` deep-equal `{ contents: 'read' }`, it has no `environment` and no `npm publish` or `write-native-manifest` step, and it has exactly one `actions/upload-artifact` step with `path: native-<platform>.tar` and `archive: false`.
- The unpack loop, run in a temp dir holding one tar of `native-dist/ios/tool` with mode `0755` (a test input), restores the file with its executable bit (`it.skipIf(process.platform === 'win32')`), and run with no tars it exits 0.
- No other workflow file contains `id-token` or `npm publish` (spec §9.6: PR workflows never have publish permissions).
- `write-native-manifest.mjs`, run on a temp dir with two test-input files, writes their sha256s. After one of them changes, `--check` exits 1 and names it.
- `check-release-version.mjs v0.0.0` exits 0 on the current tree, and `v9.9.9` exits 1.
- The README contains `npx izzy-ds@<package version> init`, no `@latest`, and the sentence `Bun isn't supported in 0.1`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/repo/release.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the files**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/repo`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/release.yml scripts docs/releasing.md README.md test/repo/release.test.ts
git commit -m "feat(dist): trusted-publishing release workflow and pinned install instructions"
```

### Task 21: The per-edit hook, `izzy-ds hook` (after Plan 2 merges and Task 17)

**Files:**
- Create: `src/lifecycle/hook/input.ts`, `src/lifecycle/hook/run.ts`, `src/cli/commands/hook.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/hook.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `RunCheckExtras`, `CheckReport` (Plan 2 `src/check/run.ts`, `report.ts`); `verifyTrust`, `pinnedInstallProblem` (Task 17); `IZZY_HOOK_MARKER` (Task 5).
- Produces:

```ts
// hook/input.ts
export type HookAgent = 'claude-code' | 'codex';
export function editedFiles(agent: HookAgent, input: unknown): string[];   // absolute paths
// hook/run.ts
export interface HookRequest { agent: HookAgent; source: 'project' | 'plugin'; stdin: string }
export interface HookDeps {
  runCheck: (opts: RunCheckOptions, extras?: RunCheckExtras) => Promise<CheckReport>;   // default: Plan 2's runCheck
  verifyTrust(root: string): Promise<TrustStatus>;
  pinnedInstallProblem(root: string): Promise<string | null>;
}
export async function runHook(req: HookRequest, deps: HookDeps): Promise<{ stdout: string; exitCode: 0 }>;
```

- **Input.** stdin is capped at 32 MiB.
  - Claude Code: `tool_input.file_path`, as in the verified PostToolUse `Write` example. `Edit` has the same field.
  - Codex: `apply_patch` puts the patch in `tool_input.command` (Codex hooks docs). The paths come from the `*** Add File: `, `*** Update File: ` and `*** Move to: ` lines, following the grammar in `openai/codex` `codex-rs/core/assets/tools/apply_patch.lark`, resolved against `cwd`.
- **Flow.** Each check either stops silently or continues to the next:
  1. Keep only `.swift` and `.kt` files. If none are left, print nothing; web files are impeccable's hook.
  2. Walk up from `cwd` to the directory with `.izzy-ds/config.json`, and keep only files inside it (`resolveInside`).
  3. Under `--source plugin`, when `.claude/settings.json` already has an `IZZY_HOOK_MARKER` entry, print nothing.
  4. If `pinnedInstallProblem` returns a problem, emit it as a `systemMessage`.
  5. If `verifyTrust` is not trusted, emit `systemMessage`: `izzy-ds hook suspended: <reasons>. Ask the developer to run npx izzy-ds trust in a terminal.` Nothing else runs.
  6. Otherwise call `runCheck({ root, tier: 'edit', scope: { all: false, files, components: [] }, stages: ['source'] }, { readOnly: true })`. `readOnly` keeps the developer's `.izzy-ds/cache/last-report.json`, which `check --accept` reads.
     - Every executable this run can reach has been digested at step 5: the package's native files, and through Plan 0's `trustExecutables` Plan 5's SwiftLint and both of Plan 6's detekt engines. Plan 6's v2 engine runs only for files v1 can't parse.
     - Missing tools, such as an unfetched JAR or no JDK 21 (`compat.json` `java: "21"`), come back as Plan 6's `error` units. The hook shows them in the `systemMessage`.
- **Output** is the same JSON for both agents. Both shapes are verified: Claude Code PostToolUse, and Codex, which accepts `hookSpecificOutput.additionalContext` and `systemMessage` but ignores plain stdout. The exit code is always 0.
  - **Findings** (`evaluation.newFindings` and `observed`) go in `{ "hookSpecificOutput": { "hookEventName": "PostToolUse", "additionalContext": "<text>" } }`. The text has:
    - the header `izzy-ds edit-tier check (advisory; CI is authoritative): <n> findings`
    - one line per finding, `<file>:<line> <rule> <message>`, up to 20
    - the last line `Use registry tokens (specs/index.md) or propose a token change.`
  - `evaluation.errors` go in a `systemMessage`.
  - When `evaluation.skippedLocally` is non-empty and findings are printed, a final line `<n> checks run in CI only` is added. It is information only.
  - A clean run prints nothing.

- [ ] **Step 1: Write the failing tests**

The stdin fixtures are test inputs shaped like the verified examples.
- `editedFiles` returns the Claude `Write` `file_path`, and a Codex patch's added and updated files, not its deleted ones. A Windows `file_path` such as `C:\\repo\\Sources\\A.swift` (a test input) resolves inside a root of `C:\\repo` and reaches `runCheck` as the POSIX `Sources/A.swift`.
- A `.tsx` edit doesn't call `runCheck` and prints nothing.
- A `.swift` edit in a trusted repo calls `runCheck` once, with `tier: 'edit'`, `stages: ['source']` and `readOnly: true`. It prints `additionalContext` listing the stub report's finding.
- In an untrusted repo (a native digest changed after trust, Review Focus 5), `runCheck` isn't called, and `systemMessage` names the changed file.
- A version range in `package.json` gives the suspended message without calling `runCheck`.
- `--source plugin` with the project hook present prints nothing.
- A file outside the root is ignored.
- Every path exits 0. Malformed stdin prints nothing and exits 0.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/hook.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`hook --agent <claude-code|codex> [--source project|plugin]` reads stdin and calls `runHook` with the default deps.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/hook.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/hook src/cli test/lifecycle/hook.test.ts
git commit -m "feat(lifecycle): trusted, pinned, edit-tier hook for Claude Code and Codex"
```

### Task 22: `izzy-ds doctor` (after Plan 2 merges)

**Files:**
- Create: `src/lifecycle/doctor.ts`, `src/cli/commands/doctor.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/doctor.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `CheckReport` (Plan 2); `BASELINE_PATH` (Plan 2 `src/check/baseline.ts`); `loadRegistry`, `homeLayout`, `STANDARD_TOKENS` (Plan 0); Tasks 4, 5, 9, 12 and 17; `requiredStandardNames` (Task 11); `semver` (added in Task 14).
- Produces:

```ts
export interface DoctorItem {
  area: 'outputs' | 'specs' | 'tokens' | 'versions' | 'hooks' | 'trust' | 'home' | 'styling' | 'readiness' | 'kit' | 'product' | 'ci-only';
  status: 'ok' | 'problem' | 'info'; message: string;
}
export interface Readiness { scope: Scope; level: Level; next: Level | null; ready: boolean; blockers: string[] }
export function readiness(config: Config, report: CheckReport, baselineExists: boolean, renderedRan: boolean): Readiness[];
export async function runDoctor(root: string, opts: { rendered: boolean; offline: boolean }, deps: { runCheck?: typeof runCheck; adapters: readonly Adapter[]; git?: GitRunner }): Promise<DoctorItem[]>;
```

- `doctor` covers everything in spec §9.5 and is read-only. It makes one `runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['freshness','spec','source', …(rendered ? ['rendered'] : [])] }, { readOnly: true })` call, then reports these areas:
  - **outputs and specs:** units from the freshness and spec stages
  - **tokens:** each `requiredStandardNames(config.outputs)` name (Plan 0's required `STANDARD_TOKENS`, with `size.target.<p>` only for `p` in `outputs`) that has no token in the registry at `homeLayout(config).registryRoot` is a `problem`: `required standard token <name> is missing from the registry (<purpose>)`. One `ok` item when none is missing. When the registry can't be loaded, the area is skipped; the outputs area reports that.
  - **versions:**
    - the `<p>:compat:<tool>` error units, from Plan 2's `compareTools` step
    - `installedImpeccableVersion` against compat
    - `manifest.kit` against `kitVersion()`, with the advice `run npx izzy-ds update`
  - **hooks:** an izzy-ds entry in each `HOOK_HOSTS` file that exists, and impeccable's hook files from its table
  - **trust:** `verifyTrust`
  - **home:** for a consumer, whether it is behind its home, from `listHomeTags` and `semver`. Skipped with `--offline`.
  - **styling:** each adapter's `scan().unsupported` (spec §7.1a)
  - **readiness:** the rules below
  - **kit:** locally modified kit files, and a pending journal transaction
  - **product:** for home and both, `PRODUCT.md`'s product-facts block against `productFactsBlock(config)` (spec §4.1). A consumer's PRODUCT.md is the home's copy.
  - **ci-only:** each `evaluation.skippedLocally` unit as `info`: `<unit> runs in CI only`
- **Readiness rules** (spec §9.2 step 5):
  - `observe → baseline` is ready when `BASELINE_PATH` exists, the scope has no `observed` or `newFindings`, and every `not-run` unit is listed in `gaps`.
  - `baseline → strict` is ready when the scope has no `fail` unit and no `not-run` unit, apart from `skippedLocally` units. Those are listed as `verify in CI`, not as blockers.
  - Without `--rendered`, strict readiness gets the blocker `rendered checks not run (use --rendered)`.
- The CLI prints the items, or JSON with `--json`. It returns 0 with no `problem`, 1 with one, and 2 when `runCheck` throws (`ConfigError` or `BaselineError`).

- [ ] **Step 1: Write the failing tests**

On a set-up repo with a stub `runCheck` returning literal `CheckReport`s:
- a stale freshness unit gives an `outputs` problem
- **tokens**, with registries written as test inputs:
  - `outputs: ['web','android']` and a registry holding every required name except `color.status.error` and `size.target.android` gives exactly two `tokens` problems, naming those two
  - `outputs: ['web']` and a registry with every required name except `size.target.ios` and `size.target.android` gives one `tokens` `ok` item and no problem
  - a consumer reads the registry at `.izzy-ds/home/dist/registry.json`, and with `outputs: []` no `size.target.<p>` is required
  - with no registry file, there is no `tokens` item
- a `web:compat:stylelint` error unit gives a `versions` problem with its detail
- a removed izzy-ds hook entry gives a `hooks` problem
- an untrusted repo gives a `trust` problem
- a fake `GitRunner` listing `izzy-ds-home@0.2.0`, against a pin of `0.1.0`, gives `home` behind
- a stub adapter's `unsupported: ['styled-components']` shows under `styling`
- changing `locales` without updating the product-facts block gives a `product` problem
- a `skippedLocally` unit gives an `info` item under `ci-only`, does not block strict readiness, and leaves the return code at 0
- `readiness` passes each rule above, and fails with the named blocker
- **read-only:** the sha256 of every file in the repo and in the trust dir is identical before and after `runDoctor`, and the stub records `readOnly: true`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/doctor.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/doctor.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/doctor.ts src/cli test/lifecycle/doctor.test.ts
git commit -m "feat(lifecycle): read-only izzy-ds doctor"
```

### Task 23: Recording the adopt baseline and raising levels (after Task 22)

**Files:**
- Create: `src/lifecycle/adopt/baseline.ts`
- Modify: `src/lifecycle/adopt/levels.ts`, `src/cli/commands/adopt.ts`
- Test: `test/lifecycle/baseline.test.ts`

**Interfaces:**
- Consumes: `runCheck` (Plan 2); `withAccepted`, `serializeBaseline`, `BASELINE_PATH` (Plan 2 `src/check/baseline.ts`); `readiness` (Task 22).
- Produces:

```ts
export async function baselineSnapshot(root: string, reason: string, date: string, run?: typeof runCheck): Promise<string>;
export async function planAdoptBaseline(root: string, opts: { reason: string; date: string }, deps?: { runCheck?: typeof runCheck }): Promise<Plan>;
```

- `planLevelChange` gains `deps.runCheck` and raises a level only when `readiness(...)` marks that scope `ready`. Otherwise it throws `PlanError('invalid')`, listing the blockers.

- **`baselineSnapshot`** calls `runCheck({ root, tier: 'pr', scope: { all: true } }, { readOnly: true })`.
  - If the report has error units, it refuses: `the baseline can't be recorded while checks error: <units>`. Errors are never baselineable, and recording over them would miss findings.
  - Otherwise it returns `serializeBaseline(withAccepted({ version: 1, entries: [] }, report.findings, reason, date))`.
- **`adopt --baseline --reason "<who>: <why>"`** (spec §9.2 step 3, §7.5) plans:
  - a project `create` of `BASELINE_PATH` from `baselineSnapshot`. If a baseline exists, it throws: `a baseline exists; prune it with izzy-ds check --update-baseline`.
  - one config `integrate` that moves every `observe` scope to `baseline`, with a `levelChanges` entry for each
- **`adopt --level <scope>=strict`** goes through the readiness gate.

- [ ] **Step 1: Write the failing tests**

- With a stub report holding two fail findings, the plan creates a baseline that Plan 2's `parseBaseline` accepts, with both ids. It moves `core` and `web` from `observe` to `baseline`, with the reason.
- A report holding an error unit throws.
- A second run throws.
- `--level web=strict` throws, listing `1 failing unit`, when the stub report has one `fail` for `web`. With every unit `pass`, it plans the change.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/baseline.test.ts test/lifecycle/adopt.test.ts`
Expected: FAIL. This step updates the old raising refusal in `adopt.test.ts`.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build && node dist/cli/index.js --help`
Expected: all PASS. The help lists `init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust` and `hook`, beside Plans 1–2's `build`, `check` and `attest`.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt src/cli test/lifecycle
git commit -m "feat(lifecycle): record the adopt baseline and gate level raises on readiness"
```
