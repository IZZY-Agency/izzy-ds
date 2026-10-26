# Plan 0 — Shared foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scaffold the `izzy-ds` package and land the shared types, config, safe file writing, escaping, naming, outcomes and compat modules that Plans 1–6 build on in parallel.

**Architecture:** One ESM TypeScript package (`izzy-ds`) with folder modules under `src/`. This plan fills `src/core/` and the CLI entry point; every later plan imports from `src/core/` and never redefines what is here. Adapter-specific options live under `platforms.<p>.options` in the config and are validated by each adapter's own schema, so streams can extend config without touching this plan's files.

**Tech Stack:** Node ≥ 22.20, TypeScript 7.0.2 (type-check only), tsdown 0.23.2 (bundling, no `.d.ts`), Vitest 5.0.5, zod 4.6.7, commander 15.0.0, yaml 2.9.1.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md`

## Global Constraints

- Package name `izzy-ds`, binary `izzy-ds`, `"type": "module"`, `"engines": { "node": ">=22.20" }`, licence MIT.
- Dependency versions are pinned exactly (no `^`/`~`) in `package.json`.
- Every file write in `src/` goes through `src/core/safe-fs.ts` (spec §9.6). No `fs.writeFile` elsewhere.
- Every path stored in a finding, baseline, journal or report is repo-relative POSIX (`a/b.css`), never absolute, never `\`.
- Token names match `^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$` (spec §9.6).
- Exit codes for any command: `0` ok, `1` blocking findings or disallowed `not-run`, `2` error (infrastructure, config, tool mismatch).
- Outcomes are exactly `pass | fail | error | not-run`; levels are exactly `observe | baseline | strict`; tiers are exactly `edit | pr | nightly` (spec §7.1).
- GitHub Actions in this repo: `permissions: contents: read` on PR workflows, every `uses:` pinned to a 40-hex commit SHA with the tag in a trailing comment, `persist-credentials: false` on checkout.
- No invented data anywhere. Test inputs that aren't real (long names, emoji) live only in `test/`, and a comment labels them as test inputs.
- Credits text is exactly the list in spec §13.

## Review Focus

1. **Paths that escape the repo** (`../x`, `/etc/x`, a directory symlink pointing outside, a symlinked target file). A reasonable person expects a clear refusal, never a write outside the repo. Tests: Task 5.
2. **Baselines produced on macOS and compared on Linux CI.** People expect the same finding to match on both. Tests: Task 5 (`toRepoPath` always POSIX) and Task 3 (finding paths).
3. **A malformed or hand-edited `.izzy-ds/config.json`** (bad JSON, unknown key, a wrong level). People expect one readable error naming the field, and exit code 2, not a stack trace. Tests: Task 4.
4. **Token names or values with quotes, backslashes, newlines, `*/`, `${`, or non-ASCII reaching generated code.** People expect the generated code to compile and mean the same value. Tests: Task 6.
5. **No platform detected, or an adapter that returns no results.** People expect `not-run`, never a silent green. Tests: Task 3.

---

### Task 1: Package scaffold and CLI entry

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsdown.config.ts`, `vitest.config.ts`, `.gitignore`, `.nvmrc`
- Create: `src/cli/program.ts`, `src/cli/index.ts`
- Test: `test/cli/version.test.ts`

**Interfaces:**
- Produces: `buildProgram(): Command` from `src/cli/program.ts`. Later plans register their sub-commands by adding a file `src/cli/commands/<name>.ts` that exports `register(program: Command): void` and a line in `program.ts` calling it.
- Produces: npm scripts `build`, `typecheck` (`tsc --noEmit`), `test` (`vitest run`).

- [ ] **Step 1: Write the failing test**

```ts
// test/cli/version.test.ts
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import pkg from '../../package.json' with { type: 'json' };

describe('cli', () => {
  it('prints the package version', async () => {
    let out = '';
    const program = buildProgram()
      .exitOverride()
      .configureOutput({ writeOut: (s) => (out += s) });
    await expect(program.parseAsync(['node', 'izzy-ds', '--version'])).rejects.toMatchObject({ code: 'commander.version' });
    expect(out.trim()).toBe(pkg.version);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/cli/version.test.ts`
Expected: FAIL, cannot resolve `src/cli/program.js`.

- [ ] **Step 3: Implement the scaffold**

- `package.json`:
  - `name` `izzy-ds`, `version` `0.0.0`, `type` `module`, `bin` `{ "izzy-ds": "dist/cli/index.js" }`, `files` `["dist", "skills", "templates", "native-dist", "compat.json"]`, `engines.node` `>=22.20`, `license` `MIT`.
  - Dependencies pinned exactly: commander 15.0.0, zod 4.6.7, yaml 2.9.1.
  - Dev dependencies pinned exactly: typescript 7.0.2, tsdown 0.23.2, vitest 5.0.5, @types/node 26.6.5.
- `tsconfig.json`: `strict`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `noEmit`, `resolveJsonModule`, `verbatimModuleSyntax`.
- `tsdown.config.ts`: entry `src/cli/index.ts`, format `esm`, platform `node`, `dts: false`, out `dist/cli`.
- `src/cli/program.ts`: `buildProgram()` creates a commander `Command` named `izzy-ds`, with `.version()` read from `package.json`.
- `src/cli/index.ts`: `#!/usr/bin/env node`, then `await buildProgram().parseAsync(process.argv)`.
- `.nvmrc`: `24`.
- `.gitignore`: `node_modules`, `/dist`, `/native-dist`, `coverage`, `**/.izzy-ds/cache/`, `**/build/`, `**/.gradle/`, `**/DerivedData/`, `**/.astro/`, `examples/izzy/web/dist/`. The `dist` entries are anchored to the repo root (`/dist`), so the example's generated `examples/izzy/dist/**` is committed, as the freshness check requires. Caches and native build output are ignored everywhere, including under `examples/izzy/`.

- [ ] **Step 4: Run the tests and the type check**

Run: `npm install && npx vitest run && npx tsc --noEmit && npm run build && node dist/cli/index.js --version`
Expected: tests PASS, no type errors, last command prints `0.0.0`.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json tsconfig.json tsdown.config.ts vitest.config.ts .gitignore .nvmrc src/cli test/cli
git commit -m "feat: scaffold izzy-ds package and CLI entry"
```

### Task 2: Licence, credits, README and the repo's own CI

**Files:**
- Create: `LICENSE`, `CREDITS.md`, `README.md`, `.github/workflows/ci.yml`
- Test: `test/repo/hygiene.test.ts`

**Interfaces:**
- Produces: `.github/workflows/ci.yml`, which later plans extend with jobs (iOS, Android). Every job they add must satisfy this task's test.

- [ ] **Step 1: Write the failing test**

```ts
// test/repo/hygiene.test.ts
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const wf = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const uses = JSON.stringify(wf).match(/"uses":"[^"]+"/g) ?? [];

describe('repo hygiene', () => {
  it('pins every action to a full commit SHA', () => {
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}"$/);
  });
  it('runs PR checks read-only, on pull_request only', () => {
    expect(Object.keys(wf.on)).not.toContain('pull_request_target');
    expect(wf.permissions).toEqual({ contents: 'read' });
  });
  it('never persists checkout credentials', () => {
    for (const job of Object.values<any>(wf.jobs))
      for (const step of job.steps)
        if (String(step.uses ?? '').startsWith('actions/checkout@')) expect(step.with?.['persist-credentials']).toBe(false);
  });
  it('credits every project named in the spec', () => {
    const credits = readFileSync('CREDITS.md', 'utf8');
    for (const name of ['Hardik Pandya', 'impeccable', 'Paul Bakaus', 'ehmo', 'DESIGN.md', 'Design Tokens Format Module 2025.10', 'Design Tokens Resolver Module 2025.10', 'Style Dictionary', 'Buoy', 'awesome-design-md', 'Open Design'])
      expect(credits).toContain(name);
  });
  it('is MIT licensed to IZZY Agency', () => {
    expect(readFileSync('LICENSE', 'utf8')).toMatch(/MIT License[\s\S]*Copyright \(c\) 2026 IZZY Agency/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/hygiene.test.ts`
Expected: FAIL, files not found.

- [ ] **Step 3: Write the files**

- `LICENSE`: the standard MIT text, `Copyright (c) 2026 IZZY Agency`.
- `CREDITS.md`: spec §13's list, each item with its link and licence:
  - Hardik Pandya, *Expose your design system to LLMs*, https://hvpandya.com/llm-design-systems
  - impeccable by Paul Bakaus, Apache-2.0, https://github.com/pbakaus/impeccable, including the credit to ehmo's MIT `platform-design-skills`
  - Google Labs DESIGN.md, Apache-2.0, https://github.com/google-labs-code/design.md
  - W3C Design Tokens Community Group, "Design Tokens Format Module 2025.10" and "Design Tokens Resolver Module 2025.10", W3C Community Final Specification Agreement
  - Style Dictionary contributors, Apache-2.0
  - Prior art: Buoy, VoltAgent/awesome-design-md, Open Design (nexu-io)
  - A closing line: third-party names describe compatibility only and imply no endorsement.
- `README.md`: the one-paragraph tagline from spec §0 (a kit for *your own* design system), a "Status: pre-release, not yet published" line, and links to the design doc and `CREDITS.md`. Don't add install instructions until Plan 3 ships `init`.
- `.github/workflows/ci.yml`:
  - Triggers: `pull_request`, and `push` to `main`. Top-level `permissions: contents: read`.
  - One job, `node`, on `ubuntu-latest`. Steps: checkout (`persist-credentials: false`), setup-node with `node-version-file: .nvmrc` and `cache: npm`, then `npm ci`, `npm run typecheck`, `npm test`, `npm run build`.
  - Pin `actions/checkout` v7.0.1 and `actions/setup-node` v7.1.0 to their commit SHAs. Look them up with `gh api repos/actions/checkout/git/ref/tags/v7.0.1 --jq .object.sha`, dereferencing annotated tags, and put the tag in a trailing comment.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/repo/hygiene.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add LICENSE CREDITS.md README.md .github/workflows/ci.yml test/repo
git commit -m "chore: add licence, credits, readme and pinned CI"
```

### Task 3: Core types and outcome evaluation

**Files:**
- Create: `src/core/types.ts`, `src/core/outcomes.ts`, `src/core/env.ts`
- Test: `test/core/outcomes.test.ts`

**Interfaces:**
- Produces (from `src/core/types.ts`):

```ts
export type Platform = 'web' | 'ios' | 'android';
export type Scope = 'core' | Platform;                    // 'core' = freshness, spec integrity, token tests
export type Level = 'observe' | 'baseline' | 'strict';
export type Tier = 'edit' | 'pr' | 'nightly';
export type OutcomeKind = 'pass' | 'fail' | 'error' | 'not-run';
export type Stage = 'freshness' | 'spec' | 'source' | 'rendered';

export interface RenderConfig {
  brand: string; appearance: string; direction: 'ltr' | 'rtl';
  textSize: 'default' | 'largest'; locale: string;
}
export interface Finding {
  rule: string;                       // '<scope>/<rule-id>', e.g. 'web/registry-only'
  scope: Scope;
  stage: Stage;
  message: string;
  file?: string;                      // repo-relative POSIX
  line?: number;
  symbol?: string;                    // enclosing function/selector, for identity
  snippet?: string;                   // raw offending text; normalised later by the baseline
  render?: { component: string; state: string; config: RenderConfig; element?: string; check?: string }; // check = which rendered check produced it ('a11y', 'targets', 'snapshot', 'pseudo', …)
  suppression?: { marker: string; reason?: string };   // an inline suppression was observed here
}
export interface CheckUnitResult {
  unit: string;                       // stable id, e.g. 'web:source:src/a.css' or 'ios:rendered:Button/disabled@dark-rtl-largest'
  scope: Scope;
  stage: Stage;
  outcome: OutcomeKind;
  findings: Finding[];                // non-empty only when outcome === 'fail'
  detail?: string;                    // why 'error' or 'not-run'
  requires?: 'ci-environment';        // a unit that can only run faithfully in the pinned CI image (e.g. screenshot comparison)
}
export interface Gap { unit: string; reason: string }
export interface ScopePolicy { level: Level; gaps: Gap[] }
export interface Evaluation {
  exitCode: 0 | 1 | 2;
  newFindings: Finding[];             // failing findings not covered by the baseline
  blockingNotRun: CheckUnitResult[];
  errors: CheckUnitResult[];
  observed: Finding[];                // new findings in 'observe' scopes (reported, not blocking)
  skippedLocally: CheckUnitResult[];  // not-run units with requires 'ci-environment' outside CI (reported, not blocking)
}
```

- Produces (from `src/core/env.ts`): `isCI(env: NodeJS.ProcessEnv = process.env): boolean`. True when `CI` is set to anything except `''`, `'0'` or `'false'` (case-insensitive). Every plan detects CI only through this.
- Produces (from `src/core/outcomes.ts`): `evaluate(results: CheckUnitResult[], policies: Partial<Record<Scope, ScopePolicy>>, isBaselined: (f: Finding) => boolean, env: { ci: boolean }): Evaluation`

- [ ] **Step 1: Write the failing tests**

`test/core/outcomes.test.ts`, one `it` per rule:

- `error in any scope → exitCode 2, even at observe`
- `new fail at observe → exitCode 0 and listed in observed`
- `new fail at baseline → exitCode 1`
- `baselined fail at strict → exitCode 0`
- `not-run at observe → exitCode 0`
- `not-run at baseline listed in gaps → exitCode 0`
- `not-run at baseline not in gaps → exitCode 1 and listed in blockingNotRun`
- `not-run at strict even if listed in gaps → exitCode 1`
- `scope missing from policies → treated as strict`
- `empty results for a scope present in policies → one synthetic not-run unit '<scope>:none' is evaluated` (Review Focus 5)
- `error wins over fail when both present → exitCode 2`
- `not-run with requires 'ci-environment' at strict, env.ci false → exitCode 0 and listed in skippedLocally`
- `not-run with requires 'ci-environment' at strict, env.ci true → exitCode 1`
- `isCI: 'true', '1' and 'yes' → true; unset, '', '0', 'false' and 'FALSE' → false`

Build each case from small literal `CheckUnitResult` objects with exact expected `exitCode` values as listed.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/outcomes.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `types.ts` exactly as in Interfaces, and `evaluate()` in `outcomes.ts`**

- Precedence: any `error` → 2; else any blocking `fail` or blocking `not-run` → 1; else 0.
- A scope with a policy but no results gets one synthetic `{ unit: '<scope>:none', outcome: 'not-run', detail: 'no results' }`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/outcomes.test.ts`
Expected: PASS (14 tests).

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/core/outcomes.ts src/core/env.ts test/core/outcomes.test.ts
git commit -m "feat(core): add finding types and outcome evaluation"
```

### Task 4: Config schema and loader

**Files:**
- Create: `src/core/config.ts`
- Test: `test/core/config.test.ts`, fixtures in `test/fixtures/config/`

**Interfaces:**
- Consumes: `Level`, `Gap`, `Platform` from Task 3.
- Produces:

```ts
export const CONFIG_PATH = '.izzy-ds/config.json';
export interface LevelChange { scope: Scope; from: Level; to: Level; reason: string; date: string } // date = YYYY-MM-DD
export interface PlatformConfig {
  level: Level; gaps: Gap[];
  source: string[];                   // globs of UI source files for this platform
  generated: string[];                // globs of generated files (exempt from source rules)
  components: string[];               // globs of shared component files that must each have a spec (spec §6.4); default []
  galleries: string[];                // globs of state-gallery and fixture files; '<component>' stands for a spec name; default []
  translations: string[];             // globs of translation files, a global input of the dependency graph (§7.1); default []
  options: unknown;                   // validated by the platform adapter's optionsSchema
}
export interface HomePin { url: string; ref: string; commit: string; digest: string }
export interface Config {
  version: 1;
  role: 'home' | 'consumer' | 'both';
  prefix: string;                     // /^[a-z][a-z0-9]*$/
  sourceLocale: string;               // BCP 47
  locales: string[];                  // BCP 47, includes sourceLocale
  a11yLevel: 'AA' | 'AAA';
  core: { level: Level; gaps: Gap[] };
  platforms: Partial<Record<Platform, PlatformConfig>>;   // platforms THIS repo builds and checks
  outputs: Platform[];                // platforms whose token outputs a home generates (for itself and its consumers);
                                      // must include every key of `platforms` when role is 'home' or 'both'; [] for 'consumer'
  outputOptions: Partial<Record<Platform, unknown>>;  // per-output options that shape token generation in a home
                                      // (e.g. iOS systemFontRoles, Android Material role mapping); validated by
                                      // each adapter's outputOptionsSchema; default {}
  packageDir: string;                 // repo-relative dir holding package.json, the lockfile and node_modules/izzy-ds; default '.'
  globalStyles: string[];             // globs; part of the dependency graph's global inputs
  home?: HomePin;                     // required when role === 'consumer'
  levelChanges: LevelChange[];
}
export class ConfigError extends Error { readonly field: string }  // message names the field path
export function parseConfig(json: string): Config;   // throws ConfigError
export function loadConfig(root: string): Promise<Config>;  // reads CONFIG_PATH via safe-fs readTextSafe; throws ConfigError
export function policiesOf(config: Config): Partial<Record<Scope, ScopePolicy>>;
```

- [ ] **Step 1: Write the failing tests**

- `parses a minimal valid home config`: role `both`, prefix `izzy`, `sourceLocale` `en`, `locales` `['en','fr']`, `a11yLevel` `AA`, `core` strict. Expect a deep-equal `Config`.
- `rejects malformed JSON with field '(root)'`.
- `rejects an unknown top-level key, naming it`, e.g. `{ ..., "lvl": 1 }` → `ConfigError.field === 'lvl'`.
- `rejects a level outside observe|baseline|strict, naming platforms.web.level`.
- `requires home when role is consumer`, with field `home`.
- `rejects home.commit that isn't 40 hex` and `home.digest that isn't sha256:<64 hex>`.
- `rejects home.url that is http:// or file://`. Only `https://` or a relative path (no `..` segments) is allowed.
- `requires sourceLocale to be in locales`.
- `omitting components, galleries and translations parses to []`.
- `rejects the globs '../x/**', '/abs/**' and 'a\\b', naming platforms.web.components.0`. Globs are relative, with no leading `/`, no `\` and no `..` segment.
- `accepts '<component>' in galleries and rejects it in components and translations`.
- `requires outputs to include every platform in platforms when role is home or both`, with field `outputs`.
- `requires outputs to be empty when role is consumer`, with field `outputs`.
- `defaults outputOptions to {} and packageDir to '.'`; `rejects packageDir '../x' and '/abs'`, naming `packageDir`.
- `rejects prefix 'Izzy-1'`.
- `policiesOf maps core and each platform to {level, gaps}`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/config.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement with zod**

- Use zod `strictObject`, so unknown keys fail.
- Map the first zod issue's `path.join('.')` to `ConfigError.field`; use `(root)` for JSON parse errors.
- `options` is `z.unknown()`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/config.ts test/core/config.test.ts test/fixtures/config
git commit -m "feat(core): add config schema and loader"
```

### Task 5: Safe file access

**Files:**
- Create: `src/core/safe-fs.ts`
- Test: `test/core/safe-fs.test.ts`

**Interfaces:**
- Produces:

```ts
export class UnsafePathError extends Error { readonly path: string }
export function resolveInside(root: string, rel: string): Promise<string>;      // absolute real path; throws UnsafePathError
export function readTextSafe(root: string, rel: string): Promise<string>;
export function writeFileSafe(root: string, rel: string, data: string | Uint8Array): Promise<void>;
export function removeFileSafe(root: string, rel: string): Promise<void>;          // same containment and symlink rules; missing file is not an error
export function toRepoPath(root: string, abs: string): string;                  // POSIX, no leading './'
export function sha256(data: string | Uint8Array): string;                      // 'sha256:<64 hex>'
```

- [ ] **Step 1: Write the failing tests** (each test makes its own temp dir under `os.tmpdir()` and removes it in `afterEach`)

- `rejects '../outside.txt'`, `rejects '/etc/hosts'`, `rejects 'a/../../x'`
- `rejects a path through a directory symlink that points outside root` (`it.skipIf(process.platform === 'win32')`: creating symlinks needs elevated rights there)
- `refuses to write when the target file is a symlink, even one pointing inside root` (same `skipIf`)
- `creates missing parent directories inside root`
- `removeFileSafe refuses '../x' and symlinks, and succeeds silently on a missing file` (the symlink case uses the same `skipIf`)
- `write is atomic: a pre-existing file is replaced via temp file + rename`. Assert that no `*.izzy-tmp-*` file is left behind.
- `toRepoPath returns POSIX separators` (feed it `path.join(root, 'a', 'b.css')`; expect `a/b.css`)
- `sha256('abc')` equals `sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/safe-fs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `resolveInside` takes `realpath` of the root and of the deepest existing ancestor of the target, then checks containment with `path.relative` (no leading `..`, not absolute).
- `writeFileSafe` `lstat`s an existing target and refuses symlinks. It writes `<target>.izzy-tmp-<random>` and `rename`s it into place.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/safe-fs.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/safe-fs.ts test/core/safe-fs.test.ts
git commit -m "feat(core): add contained, atomic file access"
```

### Task 6: Escaping for every output language

**Files:**
- Create: `src/core/escape.ts`
- Test: `test/core/escape.test.ts`

**Interfaces:**
- Produces:

```ts
export class EscapeError extends Error {}
export function cssIdent(s: string): string;           // CSS.escape semantics
export function cssString(s: string): string;          // returns a double-quoted CSS string
export function swiftIdentifier(s: string): string;    // throws EscapeError if not /^[A-Za-z_][A-Za-z0-9_]*$/; backticks Swift keywords
export function swiftString(s: string): string;        // double-quoted Swift literal
export function kotlinIdentifier(s: string): string;   // throws EscapeError if not /^[A-Za-z_][A-Za-z0-9_]*$/; backticks Kotlin hard keywords
export function kotlinString(s: string): string;       // double-quoted, escapes $ as \$
export function xmlText(s: string): string;
export function xmlAttr(s: string): string;
export function jsonString(s: string): string;         // JSON.stringify
export function yamlScalar(s: string): string;         // via the yaml package, always quoted
export function markdownInline(s: string): string;     // escapes \ ` * _ [ ] < > # | and leading digits+'.'
```

- [ ] **Step 1: Write the failing tests**

- For each string function, round-trip tests with test inputs labelled `// test input`: `a"b`, `a\\b`, `line1\nline2`, `*/`, `${x}`, `é ü 漢 🙂`, and the empty string. "Round-trip" means:
  - `jsonString` → `JSON.parse` returns the input.
  - `yamlScalar` → `yaml.parse` returns the input.
  - `cssString` → parsing with a small CSS-string unescape helper in the test returns the input.
  - `swiftString` and `kotlinString` → no unescaped `"`, the backslash is doubled, `kotlinString('${x}')` contains `\${x}`, and newlines become `\n`.
  - `xmlText('<a&b>')` === `'&lt;a&amp;b&gt;'`; `xmlAttr('"')` === `'&quot;'`.
- `swiftIdentifier('class')` === "`` `class` ``"; `swiftIdentifier('1abc')` throws.
- `kotlinIdentifier('object')` === "`` `object` ``"; `kotlinIdentifier('a-b')` throws.
- `cssIdent('1a')` === `'\\31 a'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/escape.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Keep the Swift and Kotlin keyword lists as constant arrays in the file: Swift reserved words, Kotlin hard keywords.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/escape.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/escape.ts test/core/escape.test.ts
git commit -m "feat(core): add per-language escaping"
```

### Task 7: Token names, platform names and the registry type

**Files:**
- Create: `src/core/names.ts`, `src/core/registry.ts`, `src/core/standard-tokens.ts`
- Test: `test/core/names.test.ts`

**Interfaces:**
- Consumes: `swiftIdentifier`, `kotlinIdentifier`, `cssIdent` (Task 6).
- Produces:

```ts
// names.ts
export const TOKEN_NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;
export type DtcgType = 'color' | 'dimension' | 'fontFamily' | 'fontWeight' | 'duration' | 'cubicBezier' | 'number'
  | 'strokeStyle' | 'border' | 'transition' | 'shadow' | 'gradient' | 'typography';
export interface PlatformNames { web: string; ios: string; android: string }
export function isValidTokenName(name: string): boolean;
export function platformNames(name: string, type: DtcgType, prefix: string): PlatformNames;
export class NameCollisionError extends Error { readonly names: [string, string]; readonly platform: Platform | 'design-md' }
export function assertNoCollisions(tokens: { name: string; type: DtcgType; tier?: 'semantic' | 'component' }[], prefix: string): void;   // tier feeds designMdSection
export function designMdName(name: string): string;   // spec §5.5: drop the first segment, dots → hyphens
export function designMdSection(name: string, type: DtcgType, tier?: 'semantic' | 'component'): 'colors' | 'typography' | 'rounded' | 'spacing' | 'components' | null;

// registry.ts
export interface RegistryToken {
  name: string; type: DtcgType; tier: 'semantic' | 'component';
  names: PlatformNames;
  aliases: string[];                  // generated project-alias names (spec §5.4), web CSS variables
}
export interface Registry {
  version: 1; prefix: string;
  tokens: RegistryToken[];
  generated: Record<Platform, string[]>;   // repo-relative POSIX paths of generated files per platform
}
export const REGISTRY_PATH = 'dist/registry.json';
export function loadRegistry(root: string): Promise<Registry>;   // via readTextSafe; validates with zod
export function indexRegistry(r: Registry): Map<string, RegistryToken>; // keyed by every web/ios/android name and alias
```

- **Standard semantic vocabulary** (`src/core/standard-tokens.ts`; decided here, after the cross-plan review). These are the kit's standard semantic token names. Plan 3's foundations templates scaffold them, `adopt` suggests them when naming clusters, and `doctor` reports a missing **required** one. Plan 4's IZZY tokens follow them. Plan 6's Material 3 `'auto'` mapping may only name tokens from this list. Projects may add their own names; the list is a vocabulary, not a cage.

  ```ts
  export interface StandardToken { name: string; type: DtcgType; required: boolean; purpose: string }      // exact names only
  export interface StandardGroup { prefix: string; type: DtcgType; purpose: string }                       // open groups: any one extra segment
  export const STANDARD_TOKENS: readonly StandardToken[];
  export const STANDARD_GROUPS: readonly StandardGroup[];
  export function standardMatch(name: string): { kind: 'token'; token: StandardToken } | { kind: 'group'; group: StandardGroup } | null;
  // exact STANDARD_TOKENS match first; otherwise a group match when name = `${prefix}.<one segment>`
  ```

  | Group | Names (required in **bold**) |
  |---|---|
  | colour, type `color` | **`color.text.default`**, `color.text.body`, `color.text.muted`, `color.text.link`, **`color.text.on-action`**, **`color.surface.page`**, `color.surface.default`, `color.surface.raised`, **`color.action.primary`**, `color.action.secondary`, `color.action.tertiary`, **`color.border.control`**, `color.border.divider`, `color.border.default`, **`color.focus.ring`**, **`color.status.error`**, `color.status.success` |
  | type `typography` | `typography.display`, `typography.headline`, `typography.title`, **`typography.body`**, `typography.label`, `typography.eyebrow` (tokens); each of these six is also a group whose children are sizes such as `.lg` / `.md` / `.sm` |
  | type `dimension` | `radius.none`, `radius.xs`, `radius.sm`, `radius.md`, `radius.lg`, `radius.xl`, **`radius.control`**, `radius.surface`; `space.page.gutter` (token); groups `space.inline`, `space.stack`, `space.inset`; `size.control.height`, `size.nav.height`, **`size.target.web`** (24px), **`size.target.ios`** (44px), **`size.target.android`** (48px); `focus.ring.width`, `focus.ring.offset` |
  | `duration` / `cubicBezier` | `motion.easing.standard` (token); group `motion.duration` |

  A required name is only required for the platforms it applies to: `size.target.<p>` only when `<p>` is in `outputs`.

- **Naming rules** (decided here; Plans 1, 4, 5 and 6 rely on them):
  - Web: `--<prefix>-<name with '.' → '-'>`, e.g. `color.text.default` → `--izzy-color-text-default`.
  - iOS, where `camel` means lowerCamel of the segments after the first, joined across `.` and `-`:
    - `color.*` → `Color.ds.<camel>`, e.g. `Color.ds.textDefault`
    - `typography.*` → `Font.ds.<camel>`
    - every other group → `DS.<Group>.<camel>`, where `<Group>` is the first segment in UpperCamel: `space.inline.md` → `DS.Space.inlineMd`, `radius.control` → `DS.Radius.control`
  - Android: `Ds<Group>.<camel>`, e.g. `color.text.default` → `DsColor.textDefault`, `space.inline.md` → `DsSpace.inlineMd`.
  - A name with only one segment, e.g. `brand`, is invalid for UI tokens: `platformNames` throws.

- [ ] **Step 1: Write the failing tests**

- `isValidTokenName` accepts `color.text.default`, `space.inline-md`; rejects `Color.x`, `color..x`, `color.`, `1color`, `color.text_default`.
- `platformNames('color.text.default','color','izzy')` deep-equals `{ web: '--izzy-color-text-default', ios: 'Color.ds.textDefault', android: 'DsColor.textDefault' }`.
- `platformNames('space.inline.md','dimension','izzy')` deep-equals `{ web: '--izzy-space-inline-md', ios: 'DS.Space.inlineMd', android: 'DsSpace.inlineMd' }`.
- `assertNoCollisions` throws `NameCollisionError` naming both tokens for `color.text.default` + `color.text-default`: they collide on ios `Color.ds.textDefault`.
- DESIGN.md collisions (spec §5.5) are checked only among tokens projected into the **same** DESIGN.md section, using `designMdSection(name, type)`: colour → `colors`, typography → `typography`, `radius.*` → `rounded`, `space.*` → `spacing`, component tier → `components`, anything else → `null` (not projected). So `typography.label` + `letter-spacing.label` don't collide (the second isn't projected), while `color.text.default` + `color.text-default` do (`platform: 'design-md'`).
- `designMdName('color.text.default')` === `'text-default'`.
- `indexRegistry` finds a token by its CSS variable, its Swift name, its Kotlin name and its alias.
- `STANDARD_TOKENS` names are all valid token names, unique, and every required entry is listed as bold in the table above (7 colour, `typography.body`, `radius.control`, 3 target sizes = 12 required). Every `STANDARD_GROUPS` prefix is a valid token name. `standardMatch('space.inline.md')` is a group match, `standardMatch('space.inline.md.x')` is `null`, `standardMatch('typography.body')` is a token match and `standardMatch('typography.body.lg')` a group match.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/names.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `names.ts` and `registry.ts`**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/names.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/names.ts src/core/registry.ts src/core/standard-tokens.ts test/core/names.test.ts
git commit -m "feat(core): add token naming, collision checks and registry type"
```

### Task 8: Seam types, adapter contract and compat manifest

These are the types Plans 1–6 meet at. Rendered check units are always named `<platform>:rendered:<Component>/<state>@<brand>,<appearance>,<direction>,<textSize>,<locale>[#<check>]` (Plan 2's `renderedUnitId` builds them). An adapter may split one state × configuration into several units by check (e.g. `#snapshot` carrying `requires: 'ci-environment'` while `#a11y` runs everywhere), and then sets `Finding.render.check` to the same name. Any other shape caches but never prunes from the baseline. They are types only, apart from `defineAdapter` and the compat functions, so every stream can start against them at once.

**Files:**
- Create: `src/core/seams.ts`, `src/core/adapter.ts`, `src/core/compat.ts`, `compat.json`, `src/adapters/index.ts`, `src/build/generators.ts`, `src/check/core-checks.ts`, `src/core/token-resolvers.ts`
- Test: `test/core/compat.test.ts`, `test/core/adapter.test.ts`

Four registries start empty, and each later plan appends to them:

- `src/adapters/index.ts` exports `export const adapters: Adapter[] = [];`. Plans 4–6 each add one entry.
- `src/build/generators.ts` exports `export const generators: Generator[] = [];`.
- `src/check/core-checks.ts` exports `export const coreChecks: CoreCheck[] = [];`.
- `src/core/token-resolvers.ts` exports `export type TokenResolver = (root: string, config: Config) => Promise<ResolvedSet>;` and `export const tokenResolvers: TokenResolver[] = [];`. Plan 1 appends exactly one resolver; Plan 2's attestations read resolved token values through it.

Plans read adapters, generators and core checks only through these arrays, never by importing another plan's module directly. That's what lets the streams run in parallel. Expect trivial rebase conflicts on these three files and on `src/cli/program.ts`, where each plan adds one `register` line.

**Interfaces:**
- Consumes: Tasks 3, 4 and 7.
- Produces:

```ts
// seams.ts — shared by tokens (Plan 1), specs/check (Plan 2), lifecycle (Plan 3) and adapters (Plans 4–6)

// Specs (Plan 2 parses and validates; everyone reads)
export interface Spec {
  kind: 'component' | 'pattern';
  name: string;                                   // e.g. 'Button'
  status: 'draft' | 'stable' | 'deprecated';
  platforms: Platform[];
  builtFrom: string[];                            // spec names
  tokens: Partial<Record<Platform, string[]>>;    // per-platform allowlist (spec §6.4)
  states: string[];
  a11y?: { role?: string; minTarget?: Partial<Record<Platform, string>> };
  i18n?: { expansion?: string; rtl?: string };
  implementations: Partial<Record<Platform, string>>;   // repo-relative POSIX
  fixtures: string[];
  file: string;                                   // repo-relative path of the spec itself
}

// Tokens (Plan 1 resolves; adapters generate platform output)
export interface Permutation { brand: string; appearance: string }
export interface ResolvedToken {
  name: string; type: DtcgType; tier: 'primitive' | 'semantic' | 'component';
  value: unknown;                                 // resolved DTCG $value
  aliasOf?: string;                               // the token this one referenced before resolution
}
export interface ResolvedSet {
  brands: string[]; appearances: string[];
  defaultPermutation: Permutation;
  permutations: { input: Permutation; tokens: Map<string, ResolvedToken> }[];
}
export interface GeneratedFile { path: string; contents: string | Uint8Array }   // path repo-relative POSIX
export interface PlatformTokenOutput {
  platform: Platform;
  generate(set: ResolvedSet, config: Config): Promise<GeneratedFile[]>;
}

// Install plans (Plan 3 applies; adapters contribute steps)
export type Owner = 'project' | 'generated' | 'kit';
export type PlanStep =
  | { kind: 'create'; path: string; contents: string; owner: Owner; source?: string }   // source = package-relative path the contents were copied from (kit files), so integrity checks can compare
  | { kind: 'integrate'; path: string; before: string; after: string; description: string }  // journaled edit in a project-owned file
  | { kind: 'managed-block'; path: string; marker: string; block: string }                   // e.g. AGENTS.md, CODEOWNERS
  | { kind: 'run'; command: string[]; description: string }                                  // e.g. ['npx','impeccable@4.7.0','install','-y','--providers=claude,codex','--scope=project']
  | { kind: 'set-platform-config'; platform: Platform; patch: Partial<Pick<PlatformConfig, 'source' | 'generated' | 'components' | 'galleries' | 'translations' | 'options'>> };
    // Plan 3 merges the patch into .izzy-ds/config.json platforms.<platform>, validating `options` with that adapter's optionsSchema
export type PackageManager = 'npm' | 'pnpm' | 'yarn-classic' | 'yarn-berry';   // Plan 3 detects it
export interface InstallContext {
  root: string; config: Config; mode: 'init' | 'adopt'; packageManager: PackageManager;
  plannedFiles: ReadonlyMap<string, string>;   // repo-relative path → contents of every file earlier steps of the SAME plan will create
                                               // or replace (Plan 3 fills it); installers read a planned file here before disk, e.g. a
                                               // consumer's synced .izzy-ds/home/** or a home's freshly imported tokens/izzy-ds.resolver.json
}

// Adoption scan (adapters report; Plan 3 renders the report)
export interface ImportedValue {
  type: DtcgType; value: string; name?: string;   // name when the project already named it (CSS var, colorset, Kotlin val)
  file: string; line?: number;
}
export interface ScanSection { platform: Platform; markdown: string; values: ImportedValue[]; unsupported: string[] }

// Generated files (Plan 1 owns `izzy-ds build`, which runs every registered generator;
// Plan 1 registers tokens/registry/DESIGN.md, Plan 2 the spec index, Plan 3 CODEOWNERS and the home artifact)
export interface Generator {
  name: string;
  roles?: Array<'home' | 'consumer'>;   // default ['home']; role 'both' runs generators for either; a consumer's `build` runs only those listing 'consumer' (e.g. the web pseudo-locale)
  checkedElsewhere?: boolean;           // true when another check already reports this generator's staleness (Plan 2's spec index, Plan 4's pseudo-locale);
                                        // Plan 1's freshness check skips it, so a stale file is reported once
  generate(root: string, config: Config): Promise<GeneratedFile[]>;
}

// Core checks (Plan 2's orchestrator runs every registered core check;
// Plan 1 registers freshness + expected-output + contrast, Plan 2 registers spec integrity + attestations)
export interface CoreCheckContext {
  root: string; config: Config; registry: Registry | null; specs: Spec[];
  tier: Tier; scope: CheckScope;
}
export interface CoreCheck { name: string; stage: 'freshness' | 'spec'; run(ctx: CoreCheckContext): Promise<CheckUnitResult[]> }

// Running a check programmatically (Plan 2 implements runCheck; Plan 3's hook and doctor call it)
export interface RunCheckOptions {
  root: string; tier: Tier; scope: CheckScope; stages?: Stage[];
  platforms?: Platform[];   // omitted = every configured platform; [] = core only. Filters adapters, compat checks,
                            // per-platform spec units and active policy scopes (CLI: --platform <p...> / --core-only)
}

// Prebuilt native executables (Plans 5–6 build them in this repo's CI; Plan 3's trust store verifies them)
export interface NativeManifest { version: 1; files: Record<string, string> }  // package-relative path → 'sha256:<hex>'
```

```ts
// adapter.ts
import type { ZodType } from 'zod';
export type CheckScope = { all: true } | { all: false; files: string[]; components: string[] };
export interface AdapterContext<O> {
  root: string; config: Config; options: O; registry: Registry; specs: Spec[];
  tier: Tier; scope: CheckScope;
}
export interface Adapter<O = unknown> {
  platform: Platform;
  optionsSchema: ZodType<O>;                     // validates platforms.<p>.options (per-app settings)
  outputOptionsSchema: ZodType<unknown>;         // validates outputOptions.<p> (token-generation settings, read in a home)
  hosts?: NodeJS.Platform[];                     // host OSes where its source/rendered stages can run (e.g. ['darwin'] for iOS);
                                                 // elsewhere runCheck reports its units as not-run with requires 'ci-environment'
  tokenOutput: PlatformTokenOutput;
  detect(root: string): Promise<boolean>;                                        // read-only
  toolVersions(root: string): Promise<Record<string, string | null>>;            // a key for EVERY tool it drives; null = not installed
  run(ctx: AdapterContext<O>, stage: 'source' | 'rendered'): Promise<CheckUnitResult[]>;
  tokenUsage(ctx: AdapterContext<O>, files: string[]): Promise<Record<string, string[]>>;  // file → registry token names referenced
  dependencies(ctx: AdapterContext<O>, files: string[]): Promise<Record<string, string[]> | null>; // file → import closure; null = can't resolve (spec §7.1)
  scan(root: string): Promise<ScanSection>;                                      // read-only, for `adopt`
  installSteps(ctx: InstallContext): Promise<PlanStep[]>;
}
export function defineAdapter<O>(a: Adapter<O>): Adapter<O>;      // identity helper for type inference

// compat.ts
export interface Compat { izzyDs: string; tools: Record<string, string> }   // tool name → exact version
export interface CompatIssue { tool: string; expected: string; installed: string | null }
export function loadCompat(): Promise<Compat>;                   // reads the package's own compat.json
export function compareTools(installed: Record<string, string | null>, compat: Compat, tools: string[]): CompatIssue[];
```

- `compat.json` starts with the verified versions from the spec research (exact):
  - `style-dictionary` 5.7.1, `@google/design.md` 0.4.0, `impeccable` 4.7.0
  - `stylelint` 17.16.0, `stylelint-declaration-strict-value` 1.12.1, `eslint-plugin-lingui` 0.16.0, `eslint-plugin-i18next` 6.1.5, `eslint-plugin-jsx-a11y` 6.10.2, `eslint-plugin-jsx-a11y-x` 0.2.0, `@axe-core/playwright` 4.14.0, `@playwright/test` 1.64.1
  - `swiftlint` 0.65.1, `swift-snapshot-testing` 1.19.7
  - `detekt` 1.23.8, `roborazzi` 1.77.0

  Plans 4–6 own their entries and may correct them, but only with a source.

- [ ] **Step 1: Write the failing tests**

- `compareTools` returns `[]` when every listed tool matches exactly.
- `compareTools` returns `{ tool:'stylelint', expected:'17.16.0', installed:'17.15.0' }` for a mismatch, and `installed: null` both for a key whose value is `null` and for an absent key.
- `compareTools` ignores tools not in its `tools` argument.
- `loadCompat()` returns an object whose `tools['style-dictionary']` is `'5.7.1'`.
- `adapter.test.ts`: `defineAdapter` with a stub adapter implementing every method type-checks, and its `optionsSchema.parse` and `outputOptionsSchema.parse` reject bad options. Use `expectTypeOf` for `run`'s return type, `Promise<CheckUnitResult[]>`, and for `dependencies`' return type, `Promise<Record<string, string[]> | null>`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/compat.test.ts test/core/adapter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `loadCompat` resolves `compat.json` relative to the package root with `import.meta.url`, so it works from `dist/` too.

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/seams.ts src/core/adapter.ts src/core/compat.ts compat.json src/adapters/index.ts src/build/generators.ts src/check/core-checks.ts src/core/token-resolvers.ts test/core/compat.test.ts test/core/adapter.test.ts
git commit -m "feat(core): add seam types, adapter contract and compat manifest"
```

### Task 9: Shared layout, package root, native verification and the trust-executables registry

These seams came out of the cross-plan review. Several plans need them, so they live here and no plan imports another plan's module for them.

**Files:**
- Create: `src/core/layout.ts`, `src/core/package-root.ts`, `src/core/native.ts`, `src/core/trust-executables.ts`
- Test: `test/core/layout.test.ts`, `test/core/native.test.ts`

**Interfaces:**
- Consumes: `Config` (Task 4), `sha256`, `resolveInside` (Task 5), `NativeManifest` (Task 8).
- Produces:

```ts
// layout.ts — the single place the home/consumer layout lives (Plans 1, 2, 3, 5, 6 read it)
export interface HomeLayout { specs: string; foundations: string; product: string; design: string; registryRoot: string; tokens: string }
export const HOME_DIR = '.izzy-ds/home';
export function homeLayout(config: Pick<Config, 'role'>): HomeLayout;

// package-root.ts
export function packageRoot(): string;   // absolute dir of the running izzy-ds package (resolved from import.meta.url; works from dist/)

// native.ts
export class NativeIntegrityError extends Error { readonly path: string }
export function loadNativeManifest(pkgRoot?: string): Promise<NativeManifest>;           // <pkgRoot>/native-dist/manifest.json
export function verifiedNativePath(rel: string, pkgRoot?: string): Promise<string>;      // absolute path; throws NativeIntegrityError when
                                                                                          // missing from the manifest, missing on disk, or digest differs

// trust-executables.ts — Plans 5 and 6 append; Plan 3's trust store and hook read it
export interface TrustedExecutable { path: string; expected?: string }   // expected = pinned 'sha256:<hex>' when known (cached tool JARs)
export type TrustExecutableResolver = (root: string, config: Config) => Promise<TrustedExecutable[]>;
export const trustExecutables: TrustExecutableResolver[] = [];
```

- `homeLayout`:
  - Roles `home` and `both`: `{ specs: 'specs', foundations: 'specs/foundations', product: 'PRODUCT.md', design: 'DESIGN.md', registryRoot: '.', tokens: 'tokens' }`.
  - Role `consumer`: the same paths prefixed with `.izzy-ds/home/`, and `registryRoot: '.izzy-ds/home'`.
  - Platform token outputs are always read at `<registryRoot>/dist/<platform>/…`.

- [ ] **Step 1: Write the failing tests**

- `homeLayout` returns the exact objects above for `both` and `consumer`.
- `verifiedNativePath` returns the absolute path for a manifest entry whose digest matches (temp package dir with a test-input file and manifest).
- It throws `NativeIntegrityError` naming the path when the file is not in the manifest, when it's missing on disk, and when one byte changes.
- `packageRoot()` returns a directory containing this package's `package.json` whose `name` is `izzy-ds`.
- `trustExecutables` starts empty.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/layout.test.ts test/core/native.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the four modules**

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/layout.ts src/core/package-root.ts src/core/native.ts src/core/trust-executables.ts test/core/layout.test.ts test/core/native.test.ts
git commit -m "feat(core): add shared layout, package root, native verification and trust registry"
```
