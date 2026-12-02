# Plan 0 — Shared foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scaffold the `izzy-ds` package and land the shared types, config, safe file writing, escaping, naming, outcomes and compat modules that Plans 1–6 build on in parallel.

**Architecture:** One ESM TypeScript package (`izzy-ds`) with folder modules under `src/`. This plan fills `src/core/` and the CLI entry point; every later plan imports from `src/core/` and never redefines what is here. Adapter-specific options live under `platforms.<p>.options` in the config and are validated by each adapter's own schema, so streams can extend config without touching this plan's files.

**Tech Stack:** Node ≥ 22.20, TypeScript 7.0.2 (type-check only), tsdown 0.23.2 (bundling, no `.d.ts`), Vitest 5.0.5, zod 4.6.7, commander 15.0.0, yaml 2.9.1.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md`

**Task order:** 1, 2, 3, 5, 4, 6, 7, 8, 9. Task 5 has no dependencies and runs before Task 4, which reads its config file through Task 5's `readTextSafe`. The numbers are kept because other plans cite them (e.g. "Plan 0 Task 5").

## Global Constraints

- Package name `izzy-ds`, binary `izzy-ds`, `"type": "module"`, `"engines": { "node": ">=22.20" }`, licence `MIT AND CC-BY-4.0` (spec §13).
- Dependency versions are pinned exactly (no `^`/`~`) in `package.json`. Task 2's hygiene test enforces it.
- Every file write in `src/` goes through `src/core/safe-fs.ts` (spec §9.6). No `fs.writeFile` elsewhere. Task 2's hygiene test enforces it; the only exceptions are the entries of its `WRITE_ALLOWLIST`, each with a reason.
- Error classes are constructed only with the signatures in their task's Interfaces, and each sets `name` to its class name.
- Every path stored in a finding, baseline, journal or report is repo-relative POSIX (`a/b.css`), never absolute, never `\`.
- Token names match `^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$` (spec §9.6).
- Exit codes for any command: `0` ok, `1` blocking findings or disallowed `not-run`, `2` error (infrastructure, config, tool mismatch).
- Outcomes are exactly `pass | fail | error | not-run`; levels are exactly `observe | baseline | strict`; tiers are exactly `edit | pr | nightly` (spec §7.1).
- GitHub Actions in this repo: `permissions: contents: read` on PR workflows, every `uses:` pinned to a 40-hex commit SHA with the tag in a trailing comment, `persist-credentials: false` on checkout.
- No invented data anywhere. Test inputs that aren't real (long names, emoji) live only in `test/`, and a comment labels them as test inputs.
- Credits text is exactly the list in spec §13.

## Review Focus

1. **Paths that escape the repo** (`../x`, `/etc/x`, a directory symlink pointing outside, a symlinked target file). A reasonable person expects a clear refusal, never a write outside the repo. Tests: Task 5.
2. **Baselines produced on macOS and compared on Linux CI.** People expect the same finding to match on both. Tests: Task 5 (`toRepoPath` always POSIX, also through a symlinked root and with `path.win32`; `isRepoPath` rejects every non-repo-relative form). Later plans call `isRepoPath` wherever they store a path.
3. **A malformed or hand-edited `.izzy-ds/config.json`** (bad JSON, unknown key, a wrong level). People expect one readable error naming the field, and exit code 2, not a stack trace. Tests: Task 4 (the field named) and Task 1 (exit code 2, no stack trace).
4. **Token names or values with quotes, backslashes, newlines, `*/`, `${`, or non-ASCII reaching generated code.** People expect the generated code to compile and mean the same value. Tests: Task 6.
5. **No platform detected, or an adapter that returns no results.** People expect `not-run`, never a silent green. Tests: Task 3.

---

### Task 1: Package scaffold and CLI entry

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsdown.config.ts`, `vitest.config.ts`, `.gitignore`, `.nvmrc`
- Create: `src/cli/program.ts`, `src/cli/index.ts`
- Test: `test/cli/version.test.ts`, `test/cli/exit-code.test.ts`

**Interfaces:**
- Produces: `buildProgram(): Command` from `src/cli/program.ts`, with `exitOverride()` already applied. Later plans register their sub-commands by adding a file `src/cli/commands/<name>.ts` that exports `register(program: Command): void` and a line in `program.ts` calling it.
- Produces: npm scripts `build` (`tsdown`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`).
- Produces: the CLI exit-code contract. Any error that reaches `src/cli/index.ts` ends the process with exit code `2` and one `error: <message>` line on stderr, never a stack trace. Commands that want `1` set `process.exitCode = 1` themselves.

- [ ] **Step 1: Write the failing tests**

```ts
// test/cli/version.test.ts
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import pkg from '../../package.json' with { type: 'json' };

describe('cli', () => {
  it('prints the package version', async () => {
    let out = '';
    const program = buildProgram().configureOutput({ writeOut: (s) => (out += s) });   // no exitOverride() here: buildProgram applies it
    await expect(program.parseAsync(['node', 'izzy-ds', '--version'])).rejects.toMatchObject({ code: 'commander.version', exitCode: 0 });
    expect(out.trim()).toBe(pkg.version);
  });
});
```

`test/cli/exit-code.test.ts` spawns the built CLI. Its `beforeAll` (timeout 60 000 ms) calls `build()` from `tsdown`, which loads `tsdown.config.ts`, so the test needs no `npm` on PATH and runs on Windows too. Then, with `spawnSync(process.execPath, ['dist/cli/index.js', ...args], { encoding: 'utf8' })`:

- `exits 2 with one readable line on an unknown option`: args `['--no-such-option']` → `status === 2`; `stderr` contains `unknown option '--no-such-option'`; `stderr` does not match `/^\s+at /m` (no stack frame).
- `exits 0 for --version and --help`: args `['--version']` → `status === 0` and `stdout === '0.0.0\n'`; args `['--help']` → `status === 0`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/cli`
Expected: FAIL, cannot resolve `src/cli/program.js`, and the build in `beforeAll` fails (no `src/cli/index.ts`).

- [ ] **Step 3: Implement the scaffold**

- `package.json`:
  - `name` `izzy-ds`, `version` `0.0.0`, `type` `module`, `bin` `{ "izzy-ds": "dist/cli/index.js" }`, `files` `["dist", "skills", "templates", "native-dist", "compat.json"]`, `engines.node` `>=22.20`, `license` `MIT AND CC-BY-4.0` (SPDX: `skills/izzy-ds/unslop.md` is CC BY 4.0, from the unslop plan).
  - Dependencies pinned exactly: commander 15.0.0, zod 4.6.7, yaml 2.9.1.
  - Dev dependencies pinned exactly: typescript 7.0.2, tsdown 0.23.2, vitest 5.0.5, @types/node 26.6.5.
  - `scripts`: `build` `tsdown`, `typecheck` `tsc --noEmit`, `test` `vitest run`.
- `tsconfig.json`: `strict`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `noEmit`, `resolveJsonModule`, `verbatimModuleSyntax`.
- `tsdown.config.ts`: entry `src/cli/index.ts`, format `esm`, platform `node`, `dts: false`, out `dist/cli`.
- `vitest.config.ts`: `test.include` `['test/**/*.test.ts']`, `test.environment` `'node'`.
- `src/cli/program.ts`: `buildProgram()` creates a commander `Command` named `izzy-ds`, with `.version()` read from `package.json`, and calls `exitOverride()` so commander throws a `CommanderError` instead of calling `process.exit`. It also declares the one global option, `--root <dir>` (W1 guide final check): the project root for every command, which otherwise finds it by walking up from the current folder to the nearest `.izzy-ds/config.json` within the git work tree (Plan 2's `projectRoot`, `src/cli/project-root.ts`). Commands read it with `command.optsWithGlobals().root`.
- `src/cli/index.ts`: `#!/usr/bin/env node`, then `await buildProgram().parseAsync(process.argv)` inside `try`/`catch`:
  - A `CommanderError` has already printed its own message. Its `exitCode` `0` (`--help`, `--version`) stays `0`; any other value becomes `process.exitCode = 2`.
  - Any other error prints `error: <message>` to stderr, with no stack, and sets `process.exitCode = 2`.
- `.nvmrc`: `24`.
- `.gitignore`: `node_modules`, `/dist`, `/native-dist`, `coverage`, `**/.izzy-ds/cache/`, `native/**/build/`, `examples/**/build/`, `.izzy-ds/**/build/`, `**/.gradle/`, `**/DerivedData/`, `**/.astro/`, `examples/izzy/web/dist/`. The `dist` entries are anchored to the repo root (`/dist`, the kit's own build). The example's generated `examples/izzy/tokens-dist/**` is committed, as the freshness check requires. Caches (`.izzy-ds/cache`, `.gradle`, `DerivedData`, `.astro`) are ignored everywhere, including under `examples/izzy/`. Native `build/` output is ignored only under `native/`, `examples/` and `.izzy-ds/`: a bare `**/build/` would also ignore the source folders `src/build/` and `test/build/`.

- [ ] **Step 4: Run the tests and the type check**

Run: `npm install && npx vitest run && npx tsc --noEmit && npm run build && node dist/cli/index.js --version`
Expected: tests PASS (3 tests), no type errors, last command prints `0.0.0`.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json tsconfig.json tsdown.config.ts vitest.config.ts .gitignore .nvmrc src/cli test/cli
git commit -m "feat: scaffold izzy-ds package and CLI entry"
```

### Task 2: Licence, credits, README and the repo's own CI

**Files:**
- Create: `LICENSE`, `CREDITS.md`, `README.md`, `.github/workflows/ci.yml`
- Modify: `package.json`, `package-lock.json` (`rolldown` 1.2.15 as an exact devDependency, for the write scan's parser)
- Test: `test/repo/hygiene.test.ts`

**Interfaces:**
- Produces: `.github/workflows/ci.yml`, which later plans extend with jobs (iOS, Android). Every job they add must satisfy this task's test.
- Produces: `WRITE_ALLOWLIST` in `test/repo/hygiene.test.ts`, the only exception to "every file write goes through `src/core/safe-fs.ts`". Each entry is a repo-relative path followed by a comment giving the reason. Later plans add their per-user writes outside the repo there (e.g. the trust store, the tools cache), one line each.
- Produces: `LOADER_ALLOWLIST` in the same file, empty here. A listed file may give a dynamic `import()` a computed specifier, and that one rule is all it waives. Each entry is a path followed by `// <reason>`. Plan 4 adds `src/adapters/web/tools.ts` for `importFromProject`.

- [ ] **Step 1: Write the failing test**

```ts
// test/repo/hygiene.test.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

// Every workflow file, parsed: the pin and checkout rules hold for each one, not only ci.yml.
const WORKFLOW_DIR = '.github/workflows';
const workflows = readdirSync(WORKFLOW_DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort()
  .map((f) => {
    const raw = readFileSync(`${WORKFLOW_DIR}/${f}`, 'utf8');
    const wf = parse(raw);
    return { file: f, raw, wf, jobs: Object.values<any>(wf.jobs ?? {}) };
  });
const ci = workflows.find((w) => w.file === 'ci.yml')!;
const isLocal = (u: string) => u.startsWith('./');
const usesOf = (wf: unknown) =>
  (JSON.stringify(wf).match(/"uses":"[^"]+"/g) ?? []).map((u) => u.slice(8, -1)).filter((u) => !isLocal(u));

// Files allowed to import a node:fs write API. One entry per line: the path, then `// <reason>`.
const WRITE_ALLOWLIST = [
  'src/core/safe-fs.ts', // the contained, atomic writer every repo write goes through (spec §9.6)
];
// Files whose dynamic import() may take a computed specifier. One entry per line: the path, then `// <reason>`. It
// waives only that rule: every other rule of the scan still applies to the file.
const LOADER_ALLOWLIST: string[] = [];
// Every node:fs API that creates, changes or removes something, and `open`: a FileHandle or fd can write, and reads
// outside safe-fs use readFile, readdir, lstat, stat, realpath and existsSync, never open.
const WRITE_BASE = ['writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename', 'mkdir', 'rm', 'unlink',
  'cp', 'rmdir', 'mkdtemp', 'symlink', 'link', 'truncate', 'chmod', 'chown', 'utimes', 'write', 'open', 'writev',
  'lchown', 'lutimes', 'lchmod', 'fchmod', 'fchown', 'futimes', 'ftruncate'];
const WRITE_APIS = [...WRITE_BASE.flatMap((n) => [n, `${n}Sync`]), 'WriteStream'];
const isWrite = (name: string) => WRITE_APIS.includes(name);
// The only fs members code outside WRITE_ALLOWLIST may take: a named import, a destructured key or `<fs>.<name>`.
// Anything else fails, writes or not (`fs.valueOf()`, `mkdtempDisposable`, a write API added in a later Node).
// `realpathSync.native` is a member of realpathSync. WRITE_APIS only words the failure.
const READ_APIS = ['readFile', 'readFileSync', 'readdir', 'readdirSync', 'stat', 'statSync', 'lstat', 'lstatSync',
  'realpath', 'realpathSync', 'existsSync', 'access', 'accessSync', 'opendir', 'opendirSync', 'createReadStream',
  'constants', 'promises', 'Dirent', 'Stats'];
// The READ_APIS that are functions, and how their calls are checked: no spread argument, and the second argument, the
// options, may only be absent, null, undefined, an encoding or an object literal without these keys. access* take a
// mode and existsSync nothing; the callback forms may take, in place of the options, an inline function or a name the
// file declares once as a function (a function declaration, or a `const` holding an arrow or function expression).
const READ_FUNCS = READ_APIS.filter((n) => !['constants', 'promises', 'Dirent', 'Stats'].includes(n));
const NO_OPTIONS = ['access', 'accessSync', 'existsSync'];
const CALLBACK_APIS = ['readFile', 'readdir', 'stat', 'lstat', 'realpath', 'opendir'];
const WRITE_OPTIONS = ['flag', 'flags', 'mode', 'fs'];
const notRead = (name: string) => `\`${name}\` from node:fs isn't in READ_APIS${isWrite(name) ? ': it writes' : ''}`;
// The write scan: its threat model and rules are under this block. FS_MODULES, the AST walk and every rule live in
// scanWrites's body, elided here.
type Lang = 'js' | 'jsx' | 'ts' | 'tsx';
// Why `code` fails the scan ('line <n>: <reason>'), or null. `computedImport` is LOADER_ALLOWLIST's waiver.
function scanWrites(code: string, lang: Lang = 'ts', { computedImport = false } = {}): string | null {
  // parseAst(code, { lang, sourceType: 'module' }), then the rules under this block
}
const importsWriteApi = (code: string, lang: Lang = 'ts'): boolean => scanWrites(code, lang) !== null;

// An exact version: no range, tag, wildcard, `||`, git or github spec.
const isExactPin = (v: string) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v);
// The package.json fields whose versions must be exact pins.
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
// `<field>: <name>@<version>` for every dependency of `pkg` that isn't an exact pin.
const unpinned = (pkg: Record<string, unknown>): string[] =>
  DEP_FIELDS.flatMap((field) => Object.entries((pkg[field] ?? {}) as Record<string, string>)
    .filter(([, v]) => !isExactPin(v))
    .map(([name, v]) => `${field}: ${name}@${v}`));

// The trigger names of a workflow's `on:`, whether it is a string, an array or a map.
const triggersOf = (on: unknown): string[] =>
  typeof on === 'string' ? [on] : Array.isArray(on) ? on.map(String) : Object.keys((on ?? {}) as object);

// Spec §13's credits list: the items under its "`CREDITS.md` and the README credit" bullet.
function specCredits(): string[] {
  const spec = readFileSync('docs/design/2026-10-26-izzy-ds-design.md', 'utf8').split('\n');
  const head = spec.findIndex((l, i) => l.startsWith('- `CREDITS.md` and the README credit') &&
    spec.slice(0, i).reverse().find((h) => h.startsWith('## ')) === '## 13. Licensing and credits');
  const items: string[] = [];
  for (const line of head === -1 ? [] : spec.slice(head + 1)) {
    if (!line.startsWith('  - ')) break;
    items.push(line.slice(4));
  }
  return items;
}
// The top-level list items of a Markdown text, without their `- `.
const listItems = (md: string) => md.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
// Markdown reduced to its text: link targets, emphasis and code ticks dropped.
const plain = (md: string) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');
// The phrases a spec credit is made of, split where the spec itself separates them (an em dash, a comma, a colon,
// parentheses, 'and'), e.g. 'Google Labs — DESIGN.md format and CLI.' -> ['Google Labs', 'DESIGN.md format', 'CLI'].
const phrases = (item: string) =>
  plain(item).replace(/\.$/, '').split(/\s*(?:—|,|:|\(|\)|\band\b)\s*/).filter((p) => p !== '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // for use inside a RegExp
// True when `text` contains `phrase` as whole words, in any letter case.
const mentions = (text: string, phrase: string) =>
  new RegExp(`(?<!\\w)${esc(phrase)}(?!\\w)`, 'i').test(text);

// The MIT License as choosealicense.com publishes it (_licenses/mit.txt in github/choosealicense.com), with this
// repo's copyright line.
const MIT = `MIT License

Copyright (c) 2026 IZZY Agency

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

describe('repo hygiene', () => {
  it('pins every action in every workflow to a full commit SHA, with the tag in a trailing comment', () => {
    expect(ci).toBeDefined();
    expect(workflows.flatMap((w) => usesOf(w.wf)).length).toBeGreaterThan(0);
    for (const { file, raw, wf } of workflows) {
      for (const u of usesOf(wf)) expect(u, file).toMatch(/@[0-9a-f]{40}$/);
      for (const line of raw.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l) && !/uses:\s*\.\//.test(l)))
        expect(line, file).toMatch(/uses: \S+@[0-9a-f]{40} # \S+/);
    }
  });
  it('runs PR checks read-only, on pull_request only', () => {
    expect(triggersOf(ci.wf.on)).toContain('pull_request');
    expect(triggersOf(ci.wf.on)).not.toContain('pull_request_target');
    // test inputs for the trigger reader
    expect(triggersOf('push')).toEqual(['push']);
    expect(triggersOf(['push', 'pull_request_target'])).toContain('pull_request_target');
    expect(ci.wf.permissions).toEqual({ contents: 'read' });
    for (const job of ci.jobs) if ('permissions' in job) expect(job.permissions).toEqual({ contents: 'read' });
  });
  it('never persists checkout credentials, in any workflow', () => {
    const checkouts = workflows.flatMap(({ file, jobs }) => jobs
      .flatMap((job) => job.steps ?? [])   // a reusable-workflow job has no steps
      .filter((step: any) => String(step.uses ?? '').startsWith('actions/checkout@'))
      .map((step: any) => ({ file, step })));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const { file, step } of checkouts) expect(step.with?.['persist-credentials'], file).toBe(false);
  });
  it('pins every package.json dependency exactly', () => {
    // test inputs for the pin check
    for (const ok of ['1.2.3', '0.0.0', '5.0.0-beta.1']) expect(isExactPin(ok), ok).toBe(true);
    for (const bad of ['*', 'latest', '^1.2.3', '~1.2.3', '1.x', '1', '>=1.0.0', '1.2.3 || 2.0.0', 'git+https://x/y.git', 'github:a/b', ''])
      expect(isExactPin(bad), bad).toBe(false);
    // test inputs for the field coverage: one range in each field that must be pinned
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
      expect(unpinned({ [field]: { x: '^1.0.0', y: '1.0.0' } }), field).toEqual([`${field}: x@^1.0.0`]);
    expect(unpinned(JSON.parse(readFileSync('package.json', 'utf8')))).toEqual([]);
  });
  it('imports node:fs write APIs only in allowlisted files', () => {
    // test inputs for the scanner itself
    const yes = [
      "import { writeFile } from 'node:fs/promises';",
      "import { mkdirSync as m } from 'node:fs';",
      "import * as fs from 'node:fs';\nfs.renameSync(a, b);",
      "import { promises as p } from 'node:fs';\np.rm(a);",
      "import fs from 'fs';\nfs.promises.writeFile(a, b);",
      "import { cp, chmodSync } from 'node:fs';",
      "const fs = require('node:fs');\nfs.writeFileSync(a, b);",
      "const { rmdir } = require('fs/promises');",
      "require('fs').symlinkSync(a, b);",
      "const { mkdtemp } = await import('node:fs/promises');",
      "(await import('fs')).truncate(a);",
      "import('fs').then((m) => m.utimes(a, b, c));",
      "export { writeFile } from 'node:fs/promises';",
      "export { link as l } from 'fs';",
      "import fs from 'node:fs';\nconst { writeFile } = fs;",
      "import fs from 'node:fs';\nconst { rm } = fs.promises;",
      "import { promises } from 'node:fs';\nconst { writeFile } = promises;",
      "import fs from 'node:fs';\nconst { promises: p } = fs;\nconst { chown } = p;",
      "import fs from 'node:fs';\nconst p = fs.promises;\np.write(a);",
      "import fs from 'node:fs'\nfs.writeSync(fd, b)\nimport { x } from './x'",
      // nested destructuring, at any depth
      "import { promises: { rm } } from 'node:fs';",
      "import fs from 'node:fs';\nconst { promises: { rm } } = fs;",
      "const { promises: { writeFile: w } } = require('node:fs');",
      "import * as fs from 'node:fs';\nconst { promises: { readFile, rm = null } } = fs;",
      "import fs from 'node:fs';\nconst {\n  promises: {\n    mkdir,\n  },\n} = fs;",
      "import * as ns from 'node:fs';\nconst { default: { writeFile } } = ns;",
      "import fs from 'node:fs';\nconst { promises: { rm } }: typeof fs = fs;",
      // other ways to reach a write API
      "import { default as fs } from 'node:fs';\nfs.rmSync(a);",
      "import fs from 'node:fs';\nconst { readFile, ...rest } = fs;\nrest.writeFile(a, b);",
      "const w = require('fs').promises.writeFile;",
      "import fs from 'node:fs';\nfs['writeFile'](a, b);",
      "import fs from 'node:fs';\nfs.promises?.['rm'](a);",
      "export { promises } from 'node:fs';",
      "run(require('node:fs'));", // fs handed on where it can't be followed
      // open and its FileHandle, and the fd/link/stream write APIs (C4)
      "import { openSync, readFileSync } from 'node:fs';",
      "import { open } from 'node:fs/promises';\nconst fh = await open(p, 'w');\nawait fh.write(b);",
      "import fs from 'node:fs';\nconst fd = fs.openSync(p, 'w');",
      "import { open as o } from 'node:fs/promises';",
      ...['writev', 'lchown', 'lutimes', 'lchmod', 'fchmod', 'fchown', 'futimes', 'ftruncate'].flatMap((n) => [
        `import { ${n} } from 'node:fs';`,
        `import fs from 'node:fs';\nfs.${n}Sync(fd);`,
      ]),
      "import fs from 'node:fs';\nconst s = new fs.WriteStream(p);",
      "import { WriteStream } from 'node:fs';",
      // process.getBuiltinModule() and createRequire()() are require() by another name
      "process.getBuiltinModule('node:fs').writeFileSync(a, b);",
      "const fs = process.getBuiltinModule('fs');\nfs.rmSync(a);",
      "const { promises: { rm } } = process.getBuiltinModule('node:fs');",
      "run(process.getBuiltinModule('node:fs/promises'));",
      "import { createRequire } from 'node:module';\ncreateRequire(import.meta.url)('fs').rmSync(a);",
      "import { createRequire } from 'node:module';\nconst fs = createRequire(import.meta.url)('node:fs');\nfs.writeFileSync(a, b);",
      "import { createRequire } from 'node:module';\nconst { unlink } = createRequire(fileURLToPath(new URL('.', import.meta.url)))('fs/promises');",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('node:fs').rmSync(a);",
      // comments inside import braces, or between `fs` and the member
      "import { /* the one we need */ rm } from 'node:fs';",
      "import {\n  readFile, // don't use the others\n  rm,\n} from 'node:fs/promises';",
      "import fs from 'node:fs';\nfs./* x */rmSync(a);",
      "import fs from 'node:fs';\nfs // x\n  .rmSync(a);",
      "import fs from 'node:fs';\nfs/* x */.promises/* y */.rm(a);",
      "import fs from 'node:fs';\nfs?./* x */['rm'](a);",
      // a '//' inside a string or a regex literal is not a comment
      "const u = 'https://example.com'; import { rm } from 'node:fs';",
      "const re = /\\/\\//; import { rm } from 'node:fs';",
      // lexical bypasses of the old scan: a regex literal after `)`, a comment inside `${}`
      "if (ok) /[/*]/.test(s);\nimport { rm } from 'node:fs';\n// */",
      "const s = `${/* ` */ 1}\n/*`;\nimport { rm } from 'node:fs';\nconst t = `*/`;",
      // createRequire under another name, and every alias of what it returns
      "import { createRequire as makeRequire } from 'node:module';\nmakeRequire(import.meta.url)('node:fs').rmSync(a);",
      "import { createRequire } from 'node:module';\nconst cr = createRequire;\nconst req = cr(import.meta.url);\nconst r2 = req;\nr2('fs').rmSync(a);",
      "import mod from 'node:module';\nmod.createRequire(import.meta.url)('fs').rmSync(a);",
      // an fs binding anywhere but `<binding>.<non-write name>`: it can't be followed from there
      "import fs from 'node:fs';\nlet g;\ng = fs;\ng.rmSync(a);",
      "import fs from 'node:fs';\nconst g = fs;\ng.rmSync(a);",
      "import fs from 'node:fs';\nconst k = 'rmSync';\nfs[k](a);",
      "import fs from 'node:fs';\nReflect.get(fs, 'rmSync')(a);",
      "import * as fs from 'node:fs';\nconst o = { ...fs };\no.rmSync(a);",
      "import fs from 'node:fs';\nexport function f() { return fs; }",
      "import fs from 'node:fs';\nexport { fs };",
      "import fs from 'node:fs';\nexport default fs;",
      "import fs from 'node:fs';\nconst o = { fs };",
      "import fs from 'node:fs';\nfs.promises['readFile'](a);", // computed, even with a read name
      "import fs from 'node:fs';\nconst { ['rm']: r } = fs;",
      "import fs from 'node:fs';\nconst p = fs.promises;\np.readFile(a);",
      "export * from 'node:fs';",
      "export * as fs from 'node:fs/promises';",
      "import fs = require('node:fs');\nfs.rmSync(a);",
      // not valid syntax: a file the parser refuses can't be checked, so it fails the scan
      "import { promises: { rm } } from 'node:fs';",
      // a loader with a specifier that isn't a literal: it can't be proved not to be fs
      "const name = 'node:fs';\nrequire(name).readFileSync(a);",
      "process.getBuiltinModule(m).readFileSync(a);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq(name).readFileSync(a);",
      "const m = await import(name);",
      "await import(`node:${'fs'}`);",
      // a loader anywhere but a direct call with a literal specifier
      "const r = require;\nr('node:fs').readFileSync(a);",
      "run(require);",
      "require.resolve('pkg');",
      "const g = process.getBuiltinModule;\ng('node:fs').readFileSync(a);",
      "const { getBuiltinModule } = process;\ngetBuiltinModule('node:fs').readFileSync(a);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nrun(req);",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq.resolve('pkg');",
      "import { createRequire } from 'node:module';\nrun(createRequire);",
      "process.getBuiltinModule('node:module').createRequire(import.meta.url)('node:fs').rmSync(a);",
      // `process` anywhere but `process.<identifier>`: getBuiltinModule could be reached through it
      "process[k]('node:fs').readFileSync(a);",
      "process['getBuiltinModule']('node:fs').readFileSync(a);",
      "Reflect.get(process, 'getBuiltinModule')('node:fs').readFileSync(a);",
      "run(process);",
      "const p = process;\np.getBuiltinModule('node:fs').readFileSync(a);",
      "let p;\np = process;",
      "const { getBuiltinModule: g } = process;",
      "const { env } = process;",
      "import proc from 'node:process';\nproc[k]('node:fs').readFileSync(a);",
      // the global object reaches `process` around the rule above
      "globalThis.process[k]('node:fs').readFileSync(a);",
      "global.process.getBuiltinModule('node:fs').rmSync(a);",
      "globalThis['process'].getBuiltinModule('node:fs').rmSync(a);",
      "const g = globalThis;\ng.process.getBuiltinModule('node:fs').rmSync(a);",
      // S1: only READ_APIS: a member that isn't a write can still reach fs, and new write exports appear
      "import fs from 'node:fs';\nfs.valueOf();",
      "import { FileWriteStream } from 'node:fs';",
      "import { mkdtempDisposable } from 'node:fs/promises';",
      "import fs from 'node:fs';\nfs.mkdtempDisposableSync(p);",
      "const { watch } = require('node:fs');",
      "import fs from 'node:fs';\nconst { promises: { glob } } = fs;",
      // S2: a read call may take only read-only options: absent, an encoding, or an object literal without
      // flag, flags, mode or fs and without spread
      "import { readFileSync } from 'node:fs';\nreadFileSync(p, { flag: 'w' });",
      "import fs from 'node:fs';\nfs.createReadStream(p, { flags: 'w' });",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, { encoding: 'utf8', mode: 0o600 });",
      "import fs from 'node:fs';\nfs.readFileSync(p, { fs: custom });",
      "import fs from 'node:fs';\nfs.readFileSync(p, opts);",
      "import fs from 'node:fs';\nfs.readFileSync(p, { ...opts });",
      "import fs from 'node:fs';\nfs.readFileSync(p, { [k]: 'w' });",
      "const { readFileSync } = require('node:fs');\nreadFileSync(p, { flag: 'a' });",
      // ... and a read API used other than as a direct call, whose options can't be checked
      "import fs from 'node:fs';\nconst r = fs.readFileSync;\nr(p, { flag: 'w' });",
      "import { createReadStream } from 'node:fs';\nrun(createReadStream);",
      // S3: exporting anything that holds fs, a loader, or a function taken from fs
      "export const fs = process.getBuiltinModule('node:fs');",
      "export const { readFile } = require('node:fs');",
      "export const { promises } = require('node:fs');",
      "import { createRequire } from 'node:module';\nexport const req = createRequire(import.meta.url);",
      "import { readFile } from 'node:fs/promises';\nexport { readFile as read };",
      "const fs = require('node:fs');\nexport default fs;",
      "export { readFile } from 'node:fs/promises';", // a read API re-exported: its callers' options can't be checked
      // S4: loader aliases and member loaders
      "import { getBuiltinModule as get } from 'node:process';\nget(m).readFileSync(a);",
      "import { getBuiltinModule as get } from 'node:process';\nget('node:fs').rmSync(a);",
      "module.require('node:fs');",
      "import { Module } from 'node:module';",
      "import mod from 'node:module';\nnew mod.Module().require('node:fs');",
      "import mod from 'node:module';\nmod._load('node:fs');",
      "const r = module.require;\nr('node:fs');",
      "import { Module } from 'node:module';\nconst l = Module._load;",
      "import mod from 'node:module';\nmod.findSourceMap(x);",
      "import mod from 'node:module';\nrun(mod);",
      "const m = require('node:module');\nm.Module;",
      "process.binding('fs');",
      "process._linkedBinding('fs');",
      "process.dlopen(m, p);",
      "process.mainModule.require('node:fs');",
      "import * as P from 'node:process';\nP.default[k]('node:fs');",
      "import * as P from 'node:process';\nP.default.binding('fs');",
      // S5: code as data, and modules that run code the scan can't see
      "import x from 'data:text/javascript,export default 1';",
      "await import('data:text/javascript,1');",
      "await import(`blob:nodedata:abc`);",
      "export * from 'data:text/javascript,1';",
      "eval('1');",
      "const e = eval;",
      "new Function('return 1')();",
      "Function('return 1')();",
      "globalThis.eval('1');",
      "import vm from 'node:vm';",
      "import { Worker } from 'worker_threads';",
      "import { DatabaseSync } from 'node:sqlite';",
      "require('vm');",
      "await import('node:worker_threads');",
      "export { Script } from 'vm';",
      // S8: fs, process, require, global and globalThis are reserved names: the scan matches them by name, not scope
      "function f(fs) { return fs.x; }",
      "const process = spawn('x');",
      "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
      "try { x(); } catch (global) { y(); }",
      "const globalThis = {};",
      "import fs from './my-fs.js';",
      "const { fs } = deps;",
      "class process {}",
      "const f = (require) => 1;",
      // A1: a member loader named by a static bracket key
      "module['require']('node:fs');",
      "module?.['require']('node:fs');",
      "getModule()[`_load`]('node:fs');",
      // A2: a spread argument can carry options the scan can't see
      "import fs from 'node:fs';\nconst args = [p, { flag: 'w' }];\nfs.readFileSync(...args);",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, ...rest);",
      "import fs from 'node:fs';\nfs.existsSync(...a);",
      // A3: a loader re-exported to another file
      "export { createRequire } from 'node:module';",
      "export { createRequire as cr } from 'module';",
      "export { default as M } from 'node:module';",
      "export { getBuiltinModule } from 'node:process';",
      "export { default as proc } from 'node:process';",
      "export { binding } from 'node:process';",
      "export * from 'node:module';",
      "export * as p from 'node:process';",
      "export { require };",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nexport { req };",
      // A4: every module rule applies to TypeScript's `import X = require('…')`
      "import W = require('node:worker_threads');",
      "import V = require('vm');",
      "import D = require('data:text/javascript,1');",
      "import M = require('node:module');\nM.Module;",
      "import P = require('node:process');\nP.binding('fs');",
      "import M = require('node:module');\nexport { M };",
      "export import M = require('node:module');",
      // a type-only specifier still imports a data: module under verbatimModuleSyntax (`import {} from 'data:…'`)
      "import { type X } from 'data:text/javascript,1';",
      // A6: an identifier in the options position must be a function the file declares once, for a callback API
      "import { readFile } from 'node:fs';\nlet done = opts;\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nconst done = { flag: 'w' };\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nreadFile(p, opts, cb);",
      "import fs from 'node:fs';\nfunction done() {}\nfs.readFileSync(p, done);", // readFileSync takes no callback
      "import { readFile } from 'node:fs';\nfunction done() {}\nconst done2 = 1;\nfunction f(done) { readFile(p, done); }",
      "import fs from 'node:fs';\nfs.realpath.native(p, { flag: 'w' });",
      // A11: built-ins outside fs that write files
      "process.report.writeReport('x');",
      "import P from 'node:process';\nP.report.writeReport();",
      "import v8 from 'node:v8';\nv8.writeHeapSnapshot();",
      "import { writeHeapSnapshot } from 'v8';",
      "await import('node:v8');",
      "require('v8');",
      "import V = require('node:v8');",
      "export * from 'node:v8';",
      // ... and seen through for writes too
      "import fs from 'node:fs';\n(fs as any).rmSync(a);",
      "import fs from 'node:fs';\nfs!.writeFileSync(a, b);",
      "const fs = require('node:fs') as typeof import('node:fs');\nfs.rmSync(a);",
    ];
    const no = [
      "globalThis.structuredClone(x);",
      "import { readFile, lstat } from 'node:fs/promises';",
      "const fs = require('node:fs');\nfs.readFileSync(a);",
      "const { readFile } = require('fs/promises');",
      "import fs from 'node:fs';\nconst { stat } = fs.promises;",
      "import path from 'node:path';\nconst writeFile = 1;\npath.rm(a);",
      "const x = require('./fs');\nx.writeFile(a);",
      "import fs from 'node:fs';\nconst { promises: { readFile, stat } } = fs;",
      "import { promises as p } from 'node:fs';\nconst { constants: { O_RDONLY } } = p;",
      "const { promises: { readFile } } = require('node:fs');",
      "require('node:fs').readFileSync(a);",
      "const { readFile, ...rest } = require('node:fs');\nrest.readFileSync(a);",
      "import { readFile } from 'node:fs/promises';\nconst x = { promises: { rm: 1 } };",
      "const m = await import('./fs.js');\nconst p = await import('node:path');",
      "const { readFileSync } = process.getBuiltinModule('node:fs');",
      "import { createRequire } from 'node:module';\nconst { readFileSync } = createRequire(import.meta.url)('node:fs');",
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('./fs').rmSync(a);",
      "process.getBuiltinModule('node:path').join(a, b);",
      // a mention only in a comment: no import, no call
      "// await import('node:fs')\nexport const x = 1;",
      "/* const { rm } = await import('fs'); */\nexport const x = 1;",
      "/**\n * Never `import { writeFile } from 'node:fs'` here.\n */\nexport const x = 1;",
      "import fs from 'node:fs';\n// fs.writeFileSync(a, b)\nfs.readFileSync(a);",
      "import { readFile } from 'node:fs/promises'; // not rm, not open\nconst rm = 1;",
      // false failures of the old scan: a parenthesised load, type-only imports, mentions in strings and types
      "(process.getBuiltinModule('fs')).readFileSync(a);",
      "import type { WriteStream } from 'node:fs';",
      "import { type WriteStream, readFileSync } from 'node:fs';",
      "import fs from 'node:fs';\ntype W = typeof fs.writeFileSync;\nlet w: typeof fs.rmSync;\nfs.readFileSync(a);",
      "const s = \"import { rm } from 'node:fs'\";",
      "const s = `${/* rm */ 1}`;\nimport { readFile } from 'node:fs/promises';",
      "import { createRequire as makeRequire } from 'node:module';\nmakeRequire(import.meta.url)('node:fs').readFileSync(a);",
      // the name `fs` as a property name or key is not the binding
      "import fs from 'node:fs';\nconst o = { fs: 1 };\no.fs;\nfs.readFileSync(a);",
      "const { promises: p } = require('node:fs');\np.readFile(a);",
      // loaders called directly with a literal specifier (a template literal without `${}` is one)
      "import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nreq('./x.js');",
      "require('./x.js');\nconst p = await import(`node:path`);",
      // `process.<identifier>`, also through an import of node:process
      "process.env.CI;\nprocess.exitCode = 2;\nprocess.stderr.write('x');\nprocess.getBuiltinModule?.('node:path');",
      "import proc from 'node:process';\nproc.argv;",
      // every READ_APIS name, and realpathSync.native
      "import { readFile, readFileSync, readdir, readdirSync, stat, statSync, lstat, lstatSync, realpath, realpathSync, existsSync, " +
        "access, accessSync, opendir, opendirSync, createReadStream, constants, promises, Dirent, Stats } from 'node:fs';",
      "import fs from 'node:fs';\nfs.realpathSync.native(p);\nfs.constants.R_OK;\nfs.promises.opendir(p);",
      // read calls with read-only options
      "import fs from 'node:fs';\nfs.readFileSync(p, 'utf8');\nfs.readFileSync(p, { encoding: 'utf8' });\n" +
        "fs.readdirSync(p, { withFileTypes: true });\nfs.realpathSync.native(p);\nfs.accessSync(p, fs.constants.R_OK);",
      "import { readFile } from 'node:fs';\nreadFile(p, (err, d) => d);",
      "import { readFile } from 'node:fs/promises';\nawait readFile(p, `utf8`);\nawait readFile(p);",
      // exporting data read through fs is fine
      "import { readFile } from 'node:fs/promises';\nexport const text = await readFile(p, 'utf8');",
      // node:module's allowed members, and node:process's default through a namespace import
      "import { createRequire, isBuiltin, builtinModules } from 'node:module';\nisBuiltin('fs');\nbuiltinModules.length;",
      "import mod from 'node:module';\nmod.isBuiltin('x');\nmod.builtinModules;\nmod.createRequire(import.meta.url)('./x.js');",
      "import * as P from 'node:process';\nP.default.env.CI;",
      // `eval` and `Function` as property names, and child_process, which the scan leaves to Plan 2's runner
      "const o = { eval: 1, Function: 2 };\no.eval;\nclass A { Function() {} }",
      "import { spawn } from 'node:child_process';",
      // a reserved name declared as what it already is: fs from an fs module, process from node:process
      "import process from 'node:process';\nprocess.env.CI;",
      "import { promises as fs } from 'node:fs';\nawait fs.readFile(p);",
      "const fs = process.getBuiltinModule('node:fs');\nfs.existsSync(p);",
      // re-exports that carry no loader
      "export { isBuiltin, builtinModules } from 'node:module';\nexport { env } from 'node:process';",
      "import M = require('node:module');\nM.isBuiltin('fs');\nimport P = require('node:process');\nP.env.CI;",
      // A5: type-only declarations and specifiers carry no runtime value
      "export { type Dirent } from 'node:fs';",
      "export type { Dirent, Stats } from 'node:fs';",
      "import type { Context } from 'node:vm';",
      "import { type Context } from 'node:vm';",
      "import type * as V from 'node:worker_threads';",
      "import type { Module } from 'node:module';\nexport type { Module };",
      "export type * from 'node:module';",
      "import fs from 'node:fs';\nexport type { fs };",
      "import * as fsp from 'node:fs/promises';\nexport { type fsp };",
      "import { readFile } from 'node:fs/promises';\nexport type { readFile };",
      "import type { X } from 'data:text/javascript,1';",
      "import type T = require('node:vm');",
      // A6: the safe read overloads: null or undefined options, a declared callback, async realpath.native
      "import fs from 'node:fs';\nfs.readFileSync(p, null);\nfs.readFileSync(p, undefined);",
      "import { readFile } from 'node:fs';\nfunction done(err, d) {}\nreadFile(p, done);",
      "import { readFile } from 'node:fs';\nconst done = (err, d) => d;\nreadFile(p, 'utf8', done);\nreadFile(p, done);",
      "import fs from 'node:fs';\nfs.realpath.native(p, 'utf8', done);\nfunction done() {}",
      "import { realpath } from 'node:fs';\nrealpath.native(p, (e, r) => r);",
      "import type { HeapInfo } from 'node:v8';",
      // TypeScript wrappers change no value: `as`, `!`, `satisfies` and `<T>x` are seen through
      "import fs from 'node:fs';\n(fs as typeof fs).readFileSync(a);",
      "import fs from 'node:fs';\nfs!.readFileSync(a);",
      "import fs from 'node:fs';\n(fs satisfies object).readFileSync(a);",
      "import fs from 'node:fs';\n(<typeof fs>fs).readFileSync(a);",
      "(process as NodeJS.Process).env.CI;",
    ];
    // a dynamic import() of an fs module fails the scan whatever it reads: static imports are the house style
    const dynamic = [
      "const { readdir } = await import('node:fs/promises');",
      "import('fs').then((m) => m.readFileSync(a));",
      "const fs = await import('fs');",
      'await import("node:fs");',
      "import ( 'fs/promises' )",
      'await import(`node:fs`);',
    ];
    for (const src of [...yes, ...dynamic]) expect(importsWriteApi(src), src).toBe(true);
    for (const src of no) expect(importsWriteApi(src), src).toBe(false);
    // the reason names the API and the list
    expect(scanWrites("import { mkdtempDisposable } from 'node:fs/promises';")).toBe(
      "line 1: `mkdtempDisposable` from node:fs isn't in READ_APIS");
    expect(scanWrites("import fs from 'node:fs';\nfs.rmSync(a);")).toBe("line 2: `rmSync` from node:fs isn't in READ_APIS: it writes");
    expect(scanWrites("import fs from 'node:fs';\nfs.readFileSync(p, { flag: 'w' });")).toBe(
      'line 2: `readFileSync` from node:fs called with the option `flag`: options may only be an encoding, or an object ' +
      'literal without flag, flags, mode, fs or spread');
    expect(scanWrites("export const fs = process.getBuiltinModule('node:fs');")).toBe(
      'line 1: exports `fs`, which holds fs, a loader or a function taken from fs');
    expect(scanWrites('function f(fs) {}')).toBe(
      "line 1: `fs` is a reserved name in src/: the scan matches it by name, not scope, so it can't be declared here");
    // A10: a name imported from fs and declared again says so
    expect(scanWrites("import { stat } from 'node:fs/promises';\nrows.map(({ stat }) => stat.size);")).toBe(
      'line 2: `stat` is imported from node:fs and declared again here; rename one');
    expect(scanWrites("import { readFile } from 'node:fs/promises';\nfunction f() { const readFile = 1; return readFile; }")).toBe(
      'line 2: `readFile` is imported from node:fs and declared again here; rename one');
    // LOADER_ALLOWLIST waives only the literal-specifier rule for import(), and nothing else
    const waived = { computedImport: true };
    expect(scanWrites('const m = await import(spec);', 'ts', waived)).toBe(null);
    expect(scanWrites('const m = await import(`./${x}.js`);\nm.default;', 'ts', waived)).toBe(null);
    for (const src of ["const m = await import(spec);\nimport { rmSync } from 'node:fs';", 'require(name);',
      "await import('node:fs');", "import fs from 'node:fs';\nfs.readFileSync(p, { flag: 'w' });", 'eval(spec);'])
      expect(scanWrites(src, 'ts', waived), src).not.toBe(null);
    expect(scanWrites('const m = await import(spec);')).not.toBe(null); // not waived
    // semicolon-free code: the import clause must not run across two imports
    expect(importsWriteApi("import { readFile } from 'node:fs/promises'\nimport { rm } from './local'")).toBe(false);
    expect(importsWriteApi("import { x } from './local'\nimport { readFile } from 'node:fs/promises'\nconst rm = 1")).toBe(false);
    expect(importsWriteApi("import { a } from './a'\nimport { rm } from 'node:fs/promises'")).toBe(true);
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((f) => `src/${f.split('\\').join('/')}`)
      .filter((f) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && statSync(f).isFile());
    const langOf = (f: string): Lang => (f.endsWith('.tsx') ? 'tsx' : /\.[mc]?ts$/.test(f) ? 'ts' : 'js');
    for (const f of [...WRITE_ALLOWLIST, ...LOADER_ALLOWLIST]) expect(files, f).toContain(f);
    const failures = files.filter((f) => !WRITE_ALLOWLIST.includes(f))
      .map((f) => [f, scanWrites(readFileSync(f, 'utf8'), langOf(f), { computedImport: LOADER_ALLOWLIST.includes(f) })] as const)
      .filter(([, why]) => why !== null)
      .map(([f, why]) => `${f}: ${why}`);
    expect(failures).toEqual([]);
    // the scan still sees the one real writer, which the allowlist exempts
    expect(importsWriteApi(readFileSync('src/core/safe-fs.ts', 'utf8'))).toBe(true);
    // native.ts reads and hashes only through safe-fs: no open, no write
    expect(importsWriteApi(readFileSync('src/core/native.ts', 'utf8'))).toBe(false);
    // glob.ts only reads directories
    expect(importsWriteApi(readFileSync('src/core/glob.ts', 'utf8'))).toBe(false);
  });
  it("credits spec §13's list item for item in CREDITS.md, and the same list in the README", () => {
    // test inputs for the phrase splitter
    expect(phrases('Google Labs — DESIGN.md format and CLI.')).toEqual(['Google Labs', 'DESIGN.md format', 'CLI']);
    expect(phrases('Prior art: Buoy, VoltAgent/awesome-design-md, Open Design.')).toEqual(['Prior art', 'Buoy', 'VoltAgent/awesome-design-md', 'Open Design']);
    const spec = specCredits();
    const credits = listItems(readFileSync('CREDITS.md', 'utf8'));
    expect(spec.length).toBeGreaterThan(0);
    expect(credits).toHaveLength(spec.length);
    spec.forEach((item, i) => {
      for (const phrase of phrases(item))
        expect(mentions(plain(credits[i]!), phrase), `CREDITS.md item ${i + 1} lacks ${JSON.stringify(phrase)}`).toBe(true);
    });
    // §13: 'with links and licences'
    for (const [i, item] of credits.entries()) expect(item, `CREDITS.md item ${i + 1}`).toMatch(/\]\(https:\/\/[^)]+\)/);
    expect(credits.join('\n')).toContain('(Apache-2.0');
    const readme = readFileSync('README.md', 'utf8');
    expect(readme).toContain('\n## Credits\n');
    const section = readme.slice(readme.indexOf('\n## Credits\n') + 1).split('\n## ')[0]!;
    expect(listItems(section)).toEqual(credits);
  });
  it('is MIT licensed to IZZY Agency', () => {
    expect(readFileSync('LICENSE', 'utf8')).toBe(MIT);
  });
});
```

**The write scan** (`scanWrites`; `importsWriteApi` is `scanWrites(…) !== null`).

*Threat model.* The scan guards against **accidental or careless** writes by contributors, AI agents included: code that reaches a write API by an ordinary or semi-ordinary route. It is **not** a sandbox against deliberately obfuscated code, such as prototype-chain tricks, `eval` built from string concatenation or `Function.prototype` gymnastics. Review is the control for that. Within that model the scan works by **whitelist**: anything it can't prove read-only fails. A new bypass counts as a finding only when it uses an ordinary language feature that a contributor might write without meaning to evade.

*How it reads code.* It parses each file with `parseAst` from `rolldown/parseAst` (oxc, ESTree output, TypeScript through `lang`), so comments, strings and template literals can neither hide an fs use nor fake one. `rolldown` 1.2.15, the version tsdown already installs, is an exact devDependency (`npm install --save-dev --save-exact rolldown@1.2.15`).
- TypeScript type positions are skipped: annotations, type arguments, and `interface` and `type` declarations.
- Type-only imports and exports carry no runtime value, so they pass every runtime check: `import type`, `export type`, `import type X = require(…)`, and `type X` specifiers. A declaration whose every specifier is type-only binds nothing. The one exception is a `data:`/`blob:` specifier, which still fails, because `verbatimModuleSyntax` keeps such an import as `import {} from '…'` and so runs the module.
- Parentheses, `?.` and the TypeScript wrappers (`x as T`, `x!`, `x satisfies T`, `<T>x`) are seen through before every check.
- A failure reads `line <n>: <reason>`, and the `src/` check lists `<file>: <reason>`.

*What it covers.* The fs modules, and the routes listed below around them: loaders, `node:module`, `process` and its loading or writing members, the global object, the code-running modules, and `node:v8`. Other built-ins are not scanned.

*The rules.*
1. **fs bindings.** These are the namespace and default imports of `fs`, `node:fs`, `fs/promises` and `node:fs/promises`, and their named imports `promises` and `default`. They also include `import x = require(<fs>)` and a declared load of an fs module: `require(<fs>)`, any `.getBuiltinModule(<fs>)` or `getBuiltinModule(<fs>)`, and `createRequire(…)(<fs>)` or a declared createRequire result. Finally, `promises`, `default` and `...rest` destructured from any of those.
2. **Read APIs only.** A named import from an fs module, a key destructured from one, and `<binding>.<name>` must be in `READ_APIS`: `readFile`, `readdir`, `stat`, `lstat`, `realpath`, `opendir` and `access` with their `Sync` forms, `existsSync`, `createReadStream`, `constants`, `promises`, `Dirent` and `Stats`. `realpath.native` and `realpathSync.native` are members of `realpath` and `realpathSync`. Anything else fails, writes or not: `fs.valueOf()`, `FileWriteStream`, `mkdtempDisposable`. `WRITE_APIS` only words the failure.
3. **Read calls.** A read function may only be called directly, so its arguments can always be checked; `realpath` and `realpathSync` may also be called as `.native(…)`.
   - A spread argument fails, because it can carry options.
   - The second argument, the options, must be one of: absent; `null` or `undefined`; a string literal (an encoding); or an object literal without `flag`, `flags`, `mode` or `fs` keys, spread or computed keys.
   - The callback forms (`readFile`, `readdir`, `stat`, `lstat`, `realpath`, `opendir`) may instead take a callback there: an inline function, or a name the file declares exactly once as a function declaration or as a `const` holding an arrow or function expression. Any other identifier in that position fails, since it could hold `{ flag: 'w' }`.
   - `access*` take a mode, and `existsSync` takes nothing.
4. **Where a binding may appear.** A binding, a load, or `<value>.promises`/`<value>.default` of one may appear only as `<value>.<READ_APIS name>`, or as the value of a declaration: a load declared as a binding, or a destructuring judged like named imports. Anywhere else it fails, because the module can't be followed from there: passed as an argument, assigned (`g = fs`, `const g = fs`), a computed member (`fs[k]`, even `fs.promises['readFile']`), spread, `Reflect.*` or returned.
5. **Exports.** Nothing that holds fs, a loader or a function taken from fs is exported. That covers exported declarations and destructurings, `export { x }`, default exports, `export import X = require(…)`, and any value re-export from an fs module, including `export { readFile } from 'node:fs/promises'`, whose callers' options couldn't be checked. A loader can't be re-exported either:
   - from `node:module`, anything but `isBuiltin` and `builtinModules`;
   - from `node:process`, `getBuiltinModule`, `default` and the denied members of rule 8;
   - `export *` of `node:module` or `node:process`.
6. **Dynamic imports.** Any dynamic `import()` of an fs module fails, whatever it reads. Static imports are the house style.
7. **Loaders.**
   - `require`, `getBuiltinModule` (bare, as any `.getBuiltinModule`, or imported from `node:process` under any name) and createRequire's results may appear only as the callee of a call whose specifier is a literal: a string, or a template literal without `${}`. A createRequire result may also be the value of a declaration (`const req = createRequire(…)`), and `createRequire` itself may be the callee of any call. `.createRequire` on any object counts as createRequire.
   - A dynamic `import()` needs a literal specifier too. `LOADER_ALLOWLIST` (path plus reason, empty in Plan 0) waives that one rule for the listed files and nothing else.
   - Anything else fails: a computed specifier, an alias (`const r = require`), `require.resolve`, `req.resolve`, passing a loader along, or destructuring `require`, `getBuiltinModule` or `createRequire`.
   - Any use of a member named `require` or `_load` fails, called or not, whether it is written `.require` or with a static bracket key `['require']`: `module.require`, `module['require']`, `new Module().require`, `Module._load`, `const r = module.require`.
   - From `node:module`, only the named imports `createRequire`, `isBuiltin` and `builtinModules` are allowed. A namespace import, a default import, an `import M = require('node:module')`, or a load of it may only be used as `<module>.createRequire`, `.isBuiltin` or `.builtinModules`.
8. **`process` and the global object.**
   - `process` may appear only as `process.<identifier>`. The same goes for a namespace, default or import-equals import of `node:process`, and for `P.default` on a namespace import of it.
   - It may never be `.binding`, `._linkedBinding`, `.dlopen`, `.mainModule` or `.report`; `report.writeReport()` writes a file. Named imports of these members from `process`/`node:process` fail too.
   - A computed `process[k]`, `Reflect.*(process, …)`, or passing, assigning or destructuring `process` fails.
   - `globalThis` and `global` may appear only as `<global>.<identifier>`, and never as `.process`, `.eval` or `.Function`.
9. **Code as data, and modules that write.**
   - A `data:` or `blob:` specifier fails, static or dynamic, `import X = require(…)` included. So do `eval`, `Function`, and any value import or load of `vm`, `worker_threads` and `node:sqlite`.
   - `node:v8` fails the same way, because `v8.writeHeapSnapshot()` writes files.
   - `child_process` is not scanned: spawning processes belongs to Plan 2's runner and Plan 3's run allowlist.
10. **Reserved and shadowed names.** The scan matches names, not scopes.
    - `fs`, `process`, `require`, `global` and `globalThis` are reserved in `src/`. None of them may be declared as a local, a parameter, a function, a class or an import, and each such declaration fails with a message saying the name is reserved. The two exceptions are `fs` declared as an fs module, and `process` imported from `node:process`.
    - A name taken by a value named import from an fs module and declared again anywhere in the file fails with "`<name>` is imported from node:fs and declared again here; rename one", for example `rows.map(({ stat }) => stat.size)` after `import { stat }`.
11. **Parse errors.** Source the parser refuses fails the scan, because it can't be checked.

*Test inputs.* The scan's test inputs keep every case from the lexical scanner it replaced. They add one must-fail case for each bypass and each rule above. For example:
- the regex-after-`)` and `${}`-comment bypasses;
- `fs.valueOf()`, `mkdtempDisposable` and `readFileSync(p, { flag: 'w' })`;
- `export const fs = process.getBuiltinModule('node:fs')`;
- `require(name)`, `module.require`, `process.binding` and `P.default[k]`;
- `eval` and a `data:` import;
- a parameter named `fs`;
- `module['require']`, `readFileSync(...args)`, `export { createRequire } from 'node:module'`, `import W = require('node:worker_threads')`, `process.report.writeReport()` and `node:v8`.

They also include must-pass cases for the false failures:
- `(fs as typeof fs).readFileSync` and `import type { WriteStream }`;
- an fs module or `process` declared as what it is;
- `export { type Dirent } from 'node:fs'`, `import type { Context } from 'node:vm'` and `export type { fs }`;
- `readFileSync(p, null)`, `readFile(p, done)` with a declared `done`, and `realpath.native(p, 'utf8', done)`. Exact reasons are pinned for a few of them. The waiver is tested as narrow: with it, a computed `import()` passes, but an fs write, a destructive read option, `require(name)`, `import('node:fs')` and `eval` still fail.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/hygiene.test.ts`
Expected: FAIL, files not found.

- [ ] **Step 3: Write the files**

- `LICENSE`: the standard MIT text, `Copyright (c) 2026 IZZY Agency`.
- `CREDITS.md`: spec §13's list, each item with its link and licence. For every item, open the project's own page and record its URL. Record only URLs you actually opened; the three URLs below are starting points to confirm the same way.
  - Hardik Pandya, *Expose your design system to LLMs*, https://hvpandya.com/llm-design-systems
  - impeccable by Paul Bakaus, Apache-2.0, https://github.com/pbakaus/impeccable, including the credit to ehmo's MIT `platform-design-skills`
  - Google Labs DESIGN.md, Apache-2.0, https://github.com/google-labs-code/design.md
  - W3C Design Tokens Community Group, "Design Tokens Format Module 2025.10" and "Design Tokens Resolver Module 2025.10", W3C Community Final Specification Agreement
  - Style Dictionary contributors, Apache-2.0
  - Prior art: Buoy, VoltAgent/awesome-design-md, Open Design (nexu-io)
  - A closing line: third-party names describe compatibility only and imply no endorsement.
- `README.md`: the opening paragraph of the spec (the untitled paragraph under the title, starting "izzy-ds is an open-source kit"), a "Status: pre-release, not yet published" line, links to the design doc and `CREDITS.md`, and a "Credits" section with the same list as `CREDITS.md` (spec §13: "`CREDITS.md` and the README credit"). Don't add install instructions until Plan 3 ships `init`.
- `.github/workflows/ci.yml`:
  - Triggers: `pull_request`, and `push` to `main`. Top-level `permissions: contents: read`.
  - Job `node`, on `ubuntu-latest`. Steps: checkout (`persist-credentials: false`), setup-node with `node-version-file: .nvmrc` and `cache: npm`, then `npm ci`, `npm run typecheck`, `npm test`, `npm run build`.
  - Job `node-min`, on `ubuntu-latest`, tests on the engines floor. Steps: the same checkout (`persist-credentials: false`), setup-node with `node-version: 22.20.0` and `cache: npm`, then `npm ci` and `npm test`. It is a separate job, not a matrix, so a later plan's matrix on `node` doesn't change it.
  - Pin `actions/checkout` v7.0.1 and `actions/setup-node` v7.1.0 to their commit SHAs, looked up with `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha` (e.g. `gh api repos/actions/checkout/commits/v7.0.1 --jq .sha`; the commits endpoint resolves annotated tags to the commit). Write each as `uses: <owner>/<repo>@<sha> # <tag>`.
  - The test checks the SHA pins and `persist-credentials: false` in every `.yml` and `.yaml` file under `.github/workflows`, not only `ci.yml`. The read-only and trigger rules are checked on `ci.yml`.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/repo/hygiene.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add LICENSE CREDITS.md README.md .github/workflows/ci.yml package.json package-lock.json test/repo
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
  unit: string;                       // stable id, e.g. 'web:source:src/a.css' or 'ios:rendered:Button/disabled@izzy,dark,rtl,largest,en' (format: Task 8)
  scope: Scope;
  stage: Stage;
  outcome: OutcomeKind;
  findings: Finding[];                // non-empty only when outcome === 'fail' (findings on any other outcome are still evaluated: see evaluate())
  detail?: string;                    // why 'error' or 'not-run'
  requires?: 'ci-environment';        // a unit that can only run faithfully in the pinned CI image (e.g. screenshot comparison)
}
export interface Gap { unit: string; reason: string }
export interface ScopePolicy { level: Level; gaps: Gap[] }
export interface Evaluation {
  exitCode: 0 | 1 | 2;
  newFindings: Finding[];             // failing findings not covered by the baseline, outside 'observe' scopes
  blockingNotRun: CheckUnitResult[];
  blockingFails: CheckUnitResult[];   // blocking 'fail' units that carry no findings, so the exit code is explained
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
- `new fail at observe → exitCode 0, listed in observed, newFindings []`
- `new fail at baseline → exitCode 1`
- `baselined fail at strict → exitCode 0`
- `not-run at observe → exitCode 0`
- `not-run at baseline listed in gaps → exitCode 0`
- `not-run at baseline not in gaps → exitCode 1 and listed in blockingNotRun`
- `a gap covers only its exact unit`: gap `{ unit: 'web:source', reason: 'r' }` and a not-run unit `'web:source:src/a.css'` at baseline → exitCode 1
- `not-run at strict even if listed in gaps → exitCode 1`
- `scope missing from policies → treated as strict`: a new fail in scope `ios` with policies `{ web: { level: 'strict', gaps: [] } }` → exitCode 1 and the finding is in newFindings
- `empty results for a scope present in policies → one synthetic not-run unit '<scope>:none'` (Review Focus 5): policies `{ web: strict }`, results `[]` → exitCode 1 and `blockingNotRun[0].unit === 'web:none'`; the same with `web` at observe → exitCode 0
- `error wins over fail when both present → exitCode 2`
- `fail with no findings at baseline → exitCode 1, newFindings [] and the unit listed in blockingFails`
- `fail with no findings at observe → exitCode 0, blockingFails []`
- `a pass unit that carries findings is judged as fail for its findings`: a `pass` unit with one finding → exitCode 1 and the finding in newFindings at strict; in observed at observe; exitCode 0 when the finding is baselined (findings are never dropped)
- `a not-run unit that carries findings is still enforced as not-run, and its findings are judged too`: a `not-run` unit whose one finding is baselined → exitCode 1 and the unit in blockingNotRun at strict and at baseline (not in gaps), exitCode 0 with the unit in gaps or at observe; with `requires: 'ci-environment'` and `env.ci` false at baseline, a finding that isn't baselined → the unit in skippedLocally, the finding in newFindings, exitCode 1
- `an error unit that carries findings stays an error`: exitCode 2, the unit in errors, and its finding in newFindings (strict) or observed (observe)
- `not-run with requires 'ci-environment', env.ci false → exitCode 0 and listed in skippedLocally`, both at baseline (not in gaps) and at strict
- `not-run with requires 'ci-environment' at strict, env.ci true → exitCode 1`
- `isCI: 'true', '1' and 'yes' → true; unset, '', '0', 'false' and 'FALSE' → false`

Build each case from small literal `CheckUnitResult` objects with exact expected `exitCode` values as listed.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/outcomes.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `types.ts` exactly as in Interfaces, and `evaluate()` in `outcomes.ts`**

- Precedence: any `error` → 2; else any blocking `fail` or blocking `not-run` → 1; else 0.
- A scope with a policy but no results gets one synthetic `{ unit: '<scope>:none', outcome: 'not-run', detail: 'no results' }`.
- `newFindings` excludes observe-scope findings; those go to `observed` only.
- A gap matches a unit by exact `unit` string.
- Each unit's outcome is enforced first, and its findings are judged after, whatever the outcome:
  - An `error` unit goes to `errors`, so exit code 2 wins over 1.
  - A `not-run` unit is judged as `not-run` under its policy: gaps, `skippedLocally`, `blockingNotRun`. Findings on it don't change that.
  - A `fail` unit with no findings may go to `blockingFails` (below).
  - Then every finding on the unit is judged: a baselined one is left out, and the rest go to `observed` in an observe scope and to `newFindings` otherwise. No finding is ignored because of its unit's outcome, so a `pass` or `not-run` unit carrying findings is judged as `fail` for its findings, and an `error` unit's findings are judged too.
- `blockingFails` holds every blocking `fail` unit that has no findings (blocking follows the same scope-policy rules as for findings), so a failing exit code always has something in the `Evaluation` that explains it.
- A not-run unit with `requires: 'ci-environment'` while `env.ci === false` goes to `skippedLocally` at every level and never blocks. With `env.ci === true` the normal level rules apply.
- A `fail` with no findings counts as one blocking item at baseline and strict (nothing in it can be baselined).

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/outcomes.test.ts`
Expected: PASS (16 tests).

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/core/outcomes.ts src/core/env.ts test/core/outcomes.test.ts
git commit -m "feat(core): add finding types and outcome evaluation"
```

### Task 4: Config schema and loader

**Files:**
- Create: `src/core/config.ts`
- Test: `test/core/config.test.ts`

**Interfaces:**
- Consumes: `Level`, `Gap`, `Platform`, `Scope`, `ScopePolicy` from Task 3; `readTextSafe` from Task 5 (Task 5 runs first, see Task order).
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
  options?: unknown;                  // validated by the platform adapter's optionsSchema; absent when not given
}
export interface HomePin { url: string; ref: string; commit: string; digest: string }   // rules in Step 3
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
  home?: HomePin;                     // required when role === 'consumer'; rejected for 'home' and 'both'
  levelChanges: LevelChange[];
}
export class ConfigError extends Error {           // name = 'ConfigError'; message names the field path
  constructor(field: string, message: string);
  readonly field: string;
}
export function parseConfig(json: string): Config;   // throws ConfigError
export function loadConfig(root: string): Promise<Config>;  // reads CONFIG_PATH via readTextSafe(root, CONFIG_PATH); throws ConfigError
export function policiesOf(config: Config): Partial<Record<Scope, ScopePolicy>>;
```

- **Defaults:** `platforms` `{}`, `outputs` `[]`, `outputOptions` `{}`, `packageDir` `'.'`, `globalStyles` `[]`, `levelChanges` `[]`, `core.gaps` `[]`; in each platform `gaps`, `source`, `generated`, `components`, `galleries`, `translations` `[]`, and `options` absent. Every other field is required: `version`, `role`, `prefix`, `sourceLocale`, `locales`, `a11yLevel`, `core.level`, `platforms.<p>.level` (and `home` for a consumer).

- [ ] **Step 1: Write the failing tests**

Every rejection asserts `err instanceof ConfigError`, `err.name === 'ConfigError'` and the exact `err.field` given. Inputs that aren't real (example URLs, odd paths) are labelled `// test input`.

- `parses a minimal valid home config`: input `{"version":1,"role":"both","prefix":"izzy","sourceLocale":"en","locales":["en","fr"],"a11yLevel":"AA","core":{"level":"strict"}}` deep-equals `{ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en', 'fr'], a11yLevel: 'AA', core: { level: 'strict', gaps: [] }, platforms: {}, outputs: [], outputOptions: {}, packageDir: '.', globalStyles: [], levelChanges: [] }` (no `home` key).
- `fills platform defaults`: the minimal config plus `"platforms":{"web":{"level":"baseline"}},"outputs":["web"]` gives `platforms.web` deep-equal to `{ level: 'baseline', gaps: [], source: [], generated: [], components: [], galleries: [], translations: [] }` (no `options` key).
- `rejects malformed JSON with field '(root)'`, and a non-object root (`[]`) with field `(root)`.
- `rejects an unknown top-level key, naming it`: the minimal config plus `"lvl": 1` → field `lvl`.
- `rejects an unknown nested key, naming its full path`: `platforms.web` with an extra `"lvl": 1` → field `platforms.web.lvl`.
- `rejects a level outside observe|baseline|strict, naming platforms.web.level`.
- `requires home when role is consumer`, with field `home`.
- `rejects home when role is home or both`, with field `home`.
- `rejects home.commit that isn't 40 hex` (field `home.commit`) and `home.digest that isn't sha256:<64 hex>` (field `home.digest`).
- `accepts home.url https:// or a local path`: `https://example.com/home.git`, `../home`, `/srv/home`, `home` all parse.
- `rejects other home.url forms`, field `home.url`: `http://example.com/home.git`, `file:///srv/home`, `ssh://git@example.com/home.git`, `git@example.com:home.git`, `-uhttps://example.com`, `--upload-pack=x`.
- `checks home.ref`: `izzy-ds-home@1.2.0`, `main` and `release/1.x` parse; `-x`, `.x`, `a b` and `a;b` are rejected with field `home.ref`.
- `requires sourceLocale to be in locales`, with field `locales`.
- `rejects locales that Intl.getCanonicalLocales rejects`: `sourceLocale` `en_US` → field `sourceLocale`; `locales` `['en', 'x y']` → field `locales.1`.
- `rejects a glob that escapes or isn't POSIX, in every glob field` (one table test): for each field `platforms.web.source`, `platforms.web.generated`, `platforms.web.components`, `platforms.web.galleries`, `platforms.web.translations` and `globalStyles`, and each glob `'../x/**'`, `'/abs/**'` and `'a\\b'`, a config with that one glob in that field is rejected with field `<field>.0`.
- `rejects a glob whose alternative or character class can leave the repo` (one table test, every glob field, field `<field>.0`). It rejects:
  - `{..,src}/x/**`, `@(..)/x`, `src/{a,..}/**` and `a..b/**`;
  - `{/etc,src}/**`, `src/{a,/etc}/**`, `+(/tmp|src)/x`, `@(src|/tmp)/x`, `{C:/x,src}/**` and `src/{a,c:x}/**`;
  - `[.][.]/*`, `.[.]/*`, `[.]./*`, `src/[.][.]/x` and `[.]{.,x}/*`;
  - `.{.,x}/*`, `src/.(.|x)/*`, `src/.{a,b}/x` and `.(x)/*`;
  - `./src/**`, `src/./x/*`, `.` and `src/.`;
  - `src//components/**`, `src/` and `a//b/*.ts`;
  - `{,x}/etc/**`, `src/{a,}/x` and `{,}/**`.

  It accepts `src/{a,b}/**`, `+(src|lib)/**/*.ts`, `src/[ab]*/x.ts`, `src/[.]x/*`, `.[a-z]*/*`, `src/**/*.{ts,tsx}`, `*.{css,scss}`, `src/a.(b)`, `.storybook/*.{ts,tsx}`, `src/*.{,m}js` and `.env`.
- `rejects a duplicate locale or output, naming the entry and the value`: `locales` `['en', 'fr', 'en']` → field `locales.2`, message containing `"en"`; `['en', 'en-US', 'en-us']` → `locales.2` (BCP 47 tags are case-insensitive); `['en', 'EN']` → `locales.1`; `outputs` `['web', 'web']` → `outputs.1`, message containing `"web"`.
- `accepts '<component>' in galleries and rejects it in components and translations` (fields `platforms.web.components.0`, `platforms.web.translations.0`).
- `requires outputs to include every platform in platforms when role is home or both`, with field `outputs`.
- `requires outputs to be empty when role is consumer`, with field `outputs`.
- `rejects packageDir '../x' and '/abs'`, naming `packageDir`.
- `rejects prefix 'Izzy-1'`, field `prefix`.
- `checks levelChanges dates`: `2026-10-27` parses; `2026-13-01`, `2026-02-30` and `27/10/2026` are rejected with field `levelChanges.0.date`.
- `policiesOf maps core and each platform to {level, gaps}`: core strict and `platforms.web` at baseline with gap `{ unit: 'web:rendered', reason: 'r' }` give exactly `{ core: { level: 'strict', gaps: [] }, web: { level: 'baseline', gaps: [{ unit: 'web:rendered', reason: 'r' }] } }`.
- `refuses gaps at level strict` (W1 Next.js run, L4): a non-empty `core.gaps` with `core.level` `strict` → field `core.gaps`, message `gaps are allowed at levels observe and baseline, not at strict (design §7.1)`; the same for `platforms.<p>.gaps`. `baseline` and `observe` keep their gaps (Plan 3 records them at `observe` before the move to `baseline`).
- `loadConfig reads .izzy-ds/config.json from a temp root`: the minimal config written there loads deep-equal to the first test's object; with no file, `loadConfig` rejects with `ConfigError`, field `(file)` and message `.izzy-ds/config.json not found; izzy-ds init isn't built yet: set the project up by hand (<SETUP_GUIDE_URL>)` (W1 Next.js run, M1; `src/core/setup-guide.ts` holds the guide URL and `SET_UP_BY_HAND`).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/config.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement with zod**

- Use zod `strictObject`, so unknown keys fail.
- `ConfigError.field` is the first zod issue's `path.join('.')`. For an `unrecognized_keys` issue it is `[...path, keys[0]].join('.')`. An empty field becomes `(root)`, and so does a JSON parse error.
- `loadConfig` maps a missing file (`ENOENT` from `readTextSafe`) to `ConfigError('(file)', …)`; other read errors propagate unchanged. A ConfigError's message is `<field>: <message>`, except a file-level one (field `(file)`, `FILE_FIELD`), which is its message alone: the message names the file, and every command prints it as is (PR #15: `izzy-ds build: (file): .izzy-ds/config.json not found …`).
- `options` is `z.unknown()`.
- `sourceLocale` and each `locales` entry are BCP 47, meaning `Intl.getCanonicalLocales(value)` does not throw.
- `home.url` is accepted when it starts with `https://`, or when it is a local path, absolute or relative. A local path contains no `://`, is not of the scp form `user@host:path` (e.g. `git@…`), and `..` is allowed because the kit only reads from it. Any value starting with `-` is rejected (it would reach git as an option).
- `home.ref` matches `^[A-Za-z0-9][A-Za-z0-9._/@-]*$`.
- `levelChanges[].date` is a real calendar date written `YYYY-MM-DD`.
- Config globs (`isPosixGlob`) refuse:
  - `''`, a leading `/` or a drive prefix, any `\`, and control characters;
  - `..` anywhere, since braces and extglobs can make a `..` segment out of one that isn't a segment as written;
  - a `/` or a drive prefix straight after `{`, `,`, `(` or `|`;
  - a character class in a segment that can match `..` (`path.posix.matchesGlob('..', segment)`);
  - a `.` that starts a segment followed by `{` or `(`;
  - any `.` or empty segment (`src//x/**`, a trailing `/`), as in `isRepoPath`: walked paths never contain one;
  - a `{…}` group with an empty alternative followed by `/` (`{,x}/etc/**`);
  - `<component>` anywhere but `galleries`.

  This is defence in depth, not the boundary. Composed alternatives (`{.,x}{.,y}/**`) still pass, and containment is `expandRepoGlobs`' walk (Task 5).
- `locales` and `outputs` refuse a repeat at its own index, with the message `duplicate value "<v>"`. `locales` are compared case-insensitively, since BCP 47 tags are; `outputs` are compared exactly, since they're an enum.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/config.ts test/core/config.test.ts
git commit -m "feat(core): add config schema and loader"
```

### Task 5: Safe file access

**Files:**
- Create: `src/core/safe-fs.ts`
- Test: `test/core/safe-fs.test.ts`

**Interfaces:**
- Produces:

```ts
import path from 'node:path';
export class UnsafePathError extends Error {           // name = 'UnsafePathError'; default message names the path
  constructor(path: string, message?: string);
  readonly path: string;
}
export function resolveInside(root: string, rel: string): Promise<string>;      // absolute real path; throws UnsafePathError; '.' → the real root, '' is refused
export function readTextSafe(root: string, rel: string): Promise<string>;       // UTF-8; same containment; a missing file rejects with the raw ENOENT error
export function readBytesSafe(root: string, rel: string): Promise<Uint8Array>;  // raw bytes; same resolve + O_RDONLY|O_NOFOLLOW open path as readTextSafe (one shared helper); use for anything hashed or non-text
export function writeFileSafe(root: string, rel: string, data: string | Uint8Array, opts?: { temp?: string }): Promise<void>; // opts.temp (added by Plan 3 Task 3, round 7): a `.izzy-tmp-<16 hex>` temp name the caller derives, so it can sweep exactly it; a regular file already there is removed first, anything else refused
export function removeFileSafe(root: string, rel: string): Promise<void>;          // same containment and symlink rules; missing file is not an error
export function mkdirSafe(root: string, rel: string, place?: { temp: string; placing: (made: FolderIdentity) => Promise<void> }): Promise<FolderIdentity>; // FolderIdentity = { dev, ino, birth } (bigint; birth 0 where the file system has none). (Added by Plan 3 Task 3, round 5) one folder level whose parent exists; writeFileSafe's containment and link rules, a link at `rel` refused, EEXIST/ENOENT raw, the parent re-checked after mkdir; its lstat identity. With `place` (rounds 6 and 7): made under the caller's `.izzy-tmp-<16 hex>` name beside it, handed to `placing`, then renamed into place; an entry the last lstat finds is never replaced (EEXIST). Known limit: Node has no no-replace rename, so an empty folder made between that lstat and the rename is replaced; a folder holding anything, a file or a link makes the rename fail (ENOTEMPTY, ENOTDIR), so no content is lost. The temp folder is removed on failure
export function toRepoPath(root: string, abs: string, pathImpl: path.PlatformPath = path): string;   // result always satisfies isRepoPath, else UnsafePathError
export function isRepoPath(p: string): boolean;                                  // repo-relative POSIX: the only form stored in findings, baselines, journals, reports
export function sha256(data: string | Uint8Array): string;                      // 'sha256:<64 hex>'
```

- [ ] **Step 1: Write the failing tests** (each test makes its own temp dir under `os.tmpdir()` and removes it in `afterEach`; tests that create symlinks use `it.skipIf(process.platform === 'win32')`, because creating symlinks needs elevated rights there)

- `rejects '../outside.txt'`, `rejects '/etc/hosts'`, `rejects 'a/../../x'`, each with `UnsafePathError` whose `name === 'UnsafePathError'` and whose `path` is the given `rel`
- `resolveInside(root, '.') returns the real root` (equals `fs.realpathSync.native(root)`)
- `rejects a path through a directory symlink that points outside root` (symlink)
- `refuses to write when the target file is a symlink, even one pointing inside root` (symlink)
- `creates missing parent directories inside root`
- `readTextSafe reads a plain file inside root`; `refuses a symlink pointing outside root` with `UnsafePathError` (symlink); `rejects a missing file with code 'ENOENT'` (the raw error, not wrapped)
- `readBytesSafe` mirrors those: `refuses '../x'` (`UnsafePathError`), `refuses a symlink` (symlink), and `round-trips non-UTF-8 bytes`: a file holding `[0xff, 0xfe, 0x00, 0x80]` reads back as exactly those bytes
- `removeFileSafe refuses '../x' and symlinks, and succeeds silently on a missing file` (the symlink case is skipped on win32)
- `write replaces a pre-existing file via temp file + rename`: the content is the new data, and no `.izzy-tmp-*` file is left in the directory
- `write cleans up its temp file when the rename fails`: target `t` is an existing directory; `writeFileSafe(root, 't', 'x')` rejects, and no `.izzy-tmp-*` file is left in `root`
- `every function refuses empty and '.' segments`: `''`, `'a/'`, `'a//b'`, `'a/b/'`, `'a/.'`, `'./a'`, `'a/./b'` and `'./.'` reject with `UnsafePathError` in all five functions, and nothing is created; `'a/.'` and `'./a'` never write, read or remove an existing file `a`
- `refuses a symlink leaf in an existing directory before any mkdir` (symlink): `writeFileSafe` into `d/link.txt`, where `d` exists and `link.txt` is a symlink, rejects with `UnsafePathError` and `fs.promises.mkdir` is never called
- `write works for a destination name over 229 bytes`: the temp name does not depend on the destination's name
- `toRepoPath(root, path.join(root, 'a', 'b.css'))` === `'a/b.css'`
- `toRepoPath with path.win32`: `toRepoPath('C:\\r', 'C:\\r\\a\\b.css', path.win32)` === `'a/b.css'`
- `toRepoPath through a symlinked root` (symlink): with `link` → `real`, `toRepoPath(link, await resolveInside(link, 'a/b.css'))` === `'a/b.css'` (the file need not exist)
- `toRepoPath refuses a path outside root`: `toRepoPath(root, path.join(root, '..', 'x'))` and `toRepoPath('C:\\r', 'D:\\x', path.win32)` throw `UnsafePathError`
- `isRepoPath`: true for `'a/b.css'` and `'.izzy-ds/config.json'`; false for `''`, `'/a'`, `'C:/a'`, `'a\\b'`, `'../a'`, `'a/../b'`, `'./a'`, `'a//b'`, `'a/./b'`, `'a/'` and `'a\u0000b'`
- `sha256('abc')` equals `sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/safe-fs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- All five functions share the lexical checks on `rel`, before touching the disk. They refuse NUL, an absolute path (POSIX or Windows), a drive prefix, any `\`, `''`, an empty segment (a trailing or doubled `/`), a `.` segment unless `rel` is `.` itself (`a/.` would name `a`), and any `..` segment, even one that stays inside.
- `resolveInside` takes `realpath` of the root and of the deepest existing ancestor of the target, then checks containment with `path.relative` (no leading `..`, not absolute). `resolveInside(root, '.')` gives the real root.
- `readTextSafe` and `readBytesSafe` share one helper: it resolves through `resolveInside`, so symlinks inside root are followed and anything resolving outside is refused, then opens the resolved path with `O_RDONLY | O_NOFOLLOW` so a symlink swapped in after the check is refused. `readTextSafe` decodes the bytes as UTF-8.
- `writeFileSafe`, in this order:
  1. the lexical checks;
  2. the real path of the deepest existing ancestor must be inside the root;
  3. when the destination's directory already exists, it `lstat`s the leaf and refuses a symlink there, before any `mkdir`;
  4. `mkdir -p` of the directory, then the directory is re-checked;
  5. it `lstat`s the leaf again: a symlink is refused, and a regular file's permission bits are kept;
  6. it writes `<dir>/.izzy-tmp-<16 hex>` (flag `wx`; independent of the destination's name, so long names cannot hit `ENAMETOOLONG`) and syncs it;
  7. the directory is re-checked, and the temp file is `rename`d into place.

  On any failure after the temp file exists, it removes the temp file before rethrowing. `removeFileSafe` runs steps 1 and 2, `lstat`s the leaf (a symlink is refused, a missing file is not an error), re-checks the directory and unlinks.
- `toRepoPath`: when `pathImpl` is the host `path`, both `root` and `abs` are first replaced by `realpathSync.native` of their deepest existing ancestor with the non-existing tail re-appended, so a symlinked root (macOS `/var` → `/private/var`) gives the same result as its target. Then `pathImpl.relative(root, abs)` is split on `pathImpl.sep` and joined with `/`. A result that fails `isRepoPath` throws `UnsafePathError`.
- `isRepoPath(p)` is false when `p` is empty, absolute by `path.posix.isAbsolute` or `path.win32.isAbsolute`, contains `\`, has a `..`, `.` or empty segment (`a//b`, trailing `/`), starts with `./`, or contains a control character (U+0000–U+001F, U+007F). Later plans call it at every point where they store a path.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/safe-fs.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/safe-fs.ts test/core/safe-fs.test.ts
git commit -m "feat(core): add contained, atomic file access"
```

#### Contained glob expansion (`src/core/glob.ts`)

Every plan that expands config globs calls this, so config patterns never reach `fs.glob`. Plan 2's `expandGlobs` delegates to it, and Plan 4's `fileKinds` uses it. `fs.glob` walks wherever a pattern points: `{/etc,src}/**` lists `/etc`, and `out/**` enters a symlinked `out`.

**Files:**
- Create: `src/core/glob.ts`
- Test: `test/core/glob.test.ts`

**Interfaces:**
- Consumes: `resolveInside`, `isRepoPath`, `UnsafePathError` (Task 5).
- Produces:

```ts
export function expandRepoGlobs(root: string, globs: string[], exclude?: string[]): Promise<string[]>;
  // the repo's regular files that match one of `globs` and none of `exclude`, as sorted repo-relative POSIX paths.
  // Excludes win over includes; a `<literal>/**` exclude removes that whole directory, dot entries included.
```

- **The walk is the boundary.** It reads one directory at a time with `fs.promises.readdir(dir, { withFileTypes: true })`. It enters only real directories: never a symlink, never a directory named `node_modules` (at any depth), and never the root's `.git` entry, whatever its type (in a git worktree it is a file). A symlinked folder inside the repo isn't followed either, so a file reached only through it (`alias/a.ts`, with `alias → real`) is not returned; its real path (`real/a.ts`) is. It keeps regular files only (`isFile()`), so a symlinked file is neither followed nor returned.
- **Where each walk starts.** Each glob is walked from its literal leading segments, never its last one: `src/components/**/*.tsx` from `src/components`, and a glob whose first segment has a wildcard (`**/*.ts`, `{a,b}/x`) from the root. A segment is literal when it holds none of `* ? [ ] { } ( ) \` and doesn't start with `!`.
  - The prefix must pass `isRepoPath`. Otherwise (`/etc/*`, `../x/**`) the glob matches nothing.
  - Every prefix segment must be a real directory with exactly that name: its parent is listed and the entry looked up, so no symlink is ever walked through.
  - Each distinct start directory is walked once per call, and a start inside another start isn't walked again. The start's ancestors are listed only to find it.
  - `resolveInside` runs once per start directory. It doesn't run per file, because below a start the walk never follows a link.
- **Pruning.** A directory that an exclude names as `<literal>/**` (`tokens-dist/**`) is never entered, and neither are `node_modules` and the root's `.git`. Other excludes are matched per file.
  - Such an exclude removes that whole directory, dot entries included: `tokens-dist/**` also removes `tokens-dist/.cache/x`, which `path.posix.matchesGlob('tokens-dist/.cache/x', 'tokens-dist/**')` alone would keep. Excluding a folder means the folder.
  - Excludes win over includes.
- **Errors.** A start directory that can't be read throws, and so do the directories on the way to it. That holds however the walk reaches it: with `src/**` and `src/locked/**`, an unreadable `src/locked` throws `EACCES`, though the walk from `src` reaches it first. Any other directory that can't be read (`EACCES`, `EPERM`), or is gone, is skipped. A missing `root` gives `[]`.
- **It doesn't use `fs.glob`.** On Node 22.20, the engines floor, `fs.glob`'s `**/.*` and `**/.*/**` match nothing, so a fixed `fs.glob` walk would miss every dot path there. `readdir` sees dot entries on every version.
- **Matching.** Each walked file is matched with `path.posix.matchesGlob`. It is kept when it matches one of `globs` whose start contains it, and none of the remaining `exclude` globs. A cheap test runs first: the file's lowercased name must end with the glob's literal ending, for example `.ts` or `.tsx` for `*.{ts,tsx}`.
  - The test is taken only where it is safe: a literal ending, or the segment's only brace group, at its end, with two or more plain alternatives and no nested or escaped braces. Any other brace (`x.{ts}` and `a{b}`, which are literal for `matchesGlob`), or a `\` in the last segment, skips it, and `matchesGlob` alone decides.
  - Where it is taken, it is a necessary condition, so it never drops a file `matchesGlob` would keep.
  - A wildcard doesn't match a dot segment it doesn't name, as with `fs.glob`: `src/**/*.css` misses `src/.hidden/b.css`, and `.storybook/**` finds `.storybook/main.ts`.
  - `path.posix.matchesGlob` follows the platform. On macOS and Windows, a segment with a wildcard matches case-insensitively (`src/*.ts` matches `src/A.TS`). A literal segment matches exactly on every platform (`src/**` doesn't match `SRC/a.ts`). Literal start directories are looked up by their exact names to match.
- **Containment is structural.** Config validation (Task 4) is defence in depth, not the boundary. Composed alternatives can still pass it (`{.,x}{.,y}/**`, `@(.|x)@(.|y)/**`), but this walk never leaves the root, so they match nothing outside it.
- **Output.** A path that fails `isRepoPath` is dropped. The result is sorted, and each path appears once.

**Tests** (temp dir per test; the symlink cases are `it.skipIf(process.platform === 'win32')`, and the unreadable-directory case runs only as a non-root user off Windows):
- `.storybook/**` finds `.storybook/main.ts` and `.storybook/sub/preview.tsx`; `.env` finds `.env`; `src/.hidden/*.css` finds `src/.hidden/b.css`; and `src/**/*.css` gives only `src/a.css`.
- With a real `/etc/hosts` (skipped where there is none), `{/etc,src}/hosts`, `/etc/*` and `../*/**` give exactly `['src/hosts']`. Every directory read is inside the root (`fs.promises.readdir` calls are recorded).
- A symlinked directory pointing outside, and one pointing inside, are never entered. The recorded reads are the root and `real` only, and the result is `['real/a.txt']`.
- Only regular files are returned: no directories, no symlinks.
- The result is sorted: `['B.css', 'a.css', 'b/0.css', 'b/a.css', 'z.css']`.
- `node_modules` at any depth (`node_modules/.bin` included) and the root's `.git` are never returned and never read. An `exclude` glob (`tokens-dist/**`) removes its matches, and `src/.git/kept.js` is still found.
- A root `.git` that is a file isn't returned (`.git`, `.*` and `**/.git` give `.env` and `src/.git`).
- `src/components/**/*.tsx` reads exactly the root, `src` (both listed to find the start), `src/components` and `src/components/A`. Three globs under `src` read each directory once. `SRC/**/*.tsx` gives `[]`.
- `**/*.ts` with the excludes `tokens-dist/**`, `src/gen/**` and `**/*.test.ts` reads only the root and `src`, and gives `['src/a.ts']`.
- 50 files under one start cost at most 2 `fs.promises.realpath` calls.
- An unreadable `src/locked` is skipped under `src/**/*.ts`. `src/locked/**` rejects with `EACCES`, and so do `src/**` and `src/locked/**` together.
- For `a{b}`, `x.{ts}`, `x.{ts,tsx}`, `x\{a,b}`, `x{a,b}` and `x.{t{s,sx}}`, over files with literal braces in their names, the result equals the files `path.posix.matchesGlob` matches.
- 10 globs over 20,040 files (a web-app-shaped tree, with `tokens-dist/**` excluded) finish in under 2 s locally and under 6 s when `isCI()` (shared runners are slower). On this Mac it takes about 140 ms on Node 22.20 and later.
- A missing root gives `[]`.
- The hygiene test (Task 2) pins that `glob.ts` imports no write API.

```bash
git add src/core/glob.ts test/core/glob.test.ts test/repo/hygiene.test.ts
git commit -m "feat(core): add expandRepoGlobs, glob expansion that never leaves the repo"
```

### Task 6: Escaping for every output language

**Files:**
- Create: `src/core/escape.ts`
- Test: `test/core/escape.test.ts`

**Interfaces:**
- Produces:

```ts
export class EscapeError extends Error {                // name = 'EscapeError'
  constructor(message: string);
}
export function cssIdent(s: string): string;           // CSS.escape semantics
export function cssString(s: string): string;          // returns a double-quoted CSS string
export function swiftIdentifier(s: string): string;    // throws EscapeError if not /^[A-Za-z_][A-Za-z0-9_]*$/; backticks Swift keywords
export function swiftString(s: string): string;        // double-quoted Swift literal; `\(` can't interpolate because `\` is doubled
export function kotlinIdentifier(s: string): string;   // throws EscapeError if not /^[A-Za-z_][A-Za-z0-9_]*$/; backticks Kotlin hard keywords
export function kotlinString(s: string): string;       // double-quoted, escapes $ as \$
export function xmlText(s: string): string;            // escapes & < >, and \r as &#13;
export function xmlAttr(s: string): string;            // escapes & < > " ', and \n \r \t as &#10; &#13; &#9;
export function jsonString(s: string): string;         // JSON.stringify
export function yamlScalar(s: string): string;         // via the yaml package, always quoted
export function markdownInline(s: string): string;     // one line of inline Markdown; rules in Step 3
```

The **string functions** are `cssString`, `swiftString`, `kotlinString`, `xmlText`, `xmlAttr`, `jsonString`, `yamlScalar` and `markdownInline`. Each throws `EscapeError` on a control character other than `\n`, `\r` and `\t` (U+0000–U+001F and U+007F).

- [ ] **Step 1: Write the failing tests**

Test inputs, labelled `// test input`: `a"b`, `a\\b`, `line1\nline2`, `*/`, `${x}`, `\(x)`, `$x`, `a\tb`, `a\rb`, `a b`, `é ü 漢 🙂`, and the empty string.

- `round-trips every test input` through each string function except `markdownInline`. The test file has one small unescape helper per language, and decoding the output must return the input exactly:
  - `jsonString` → `JSON.parse`.
  - `yamlScalar` → `yaml.parse`.
  - `cssString` → a CSS-string unescape helper (strip the quotes; `\` + 1–6 hex digits + optional one space → that code point; `\` + any other character → that character).
  - `swiftString` → a Swift-literal unescape helper accepting only `\\`, `\"`, `\n`, `\r`, `\t`, `\0` and `\u{hex}`; any other backslash sequence, including `\(`, fails the test, and so does an unescaped `"`, a raw `\n` or a raw `\r` inside the quotes.
  - `kotlinString` → a Kotlin-literal unescape helper accepting only `\\`, `\"`, `\$`, `\n`, `\r`, `\t`, `\b`, `\'` and `\uXXXX`; a `$` not preceded by `\` fails the test, and so does an unescaped `"`, a raw `\n` or a raw `\r`.
  - `xmlText` and `xmlAttr` → an XML unescape helper (`&lt; &gt; &amp; &quot; &apos;`, `&#N;`, `&#xH;`). `xmlAttr`'s output contains no raw `"`, `<`, `&`, `\n`, `\r` or `\t`; `xmlText`'s output contains no raw `<`, `&` or `\r`.
- `xmlText('<a&b>')` === `'&lt;a&amp;b&gt;'`; `xmlAttr('"')` === `'&quot;'`; `xmlAttr('a\nb\tc\rd')` === `'a&#10;b&#9;c&#13;d'`.
- `every string function throws EscapeError on 'a\u0000b' and 'a\u001bb'`, with `err.name === 'EscapeError'`.
- `markdownInline escapes every special character`: the input `` a\b`c*d_e[f]g(h)i<j>k#l|m&n!o~p `` gives `` a\\b\`c\*d\_e\[f\]g\(h\)i\<j\>k\#l\|m\&n\!o\~p `` (each of `` \ ` * _ [ ] ( ) < > # | & ! ~ `` gets a backslash).
- `markdownInline escapes a leading block marker`: `- x` → `\- x`; `+ x` → `\+ x`; `= x` → `\= x`; `12. x` → `12\. x`; `3) x` → `3\) x`; while `a-b` and `a 1. b` are unchanged.
- `markdownInline keeps one line`: `x\n# h` → `x \# h`; `a\r\nb` → `a b`; `a\rb` → `a b`.
- `swiftIdentifier('class')` === "`` `class` ``"; `swiftIdentifier('1abc')` throws `EscapeError`.
- `kotlinIdentifier('object')` === "`` `object` ``"; `kotlinIdentifier('a-b')` throws `EscapeError`.
- `cssIdent('1a')` === `'\\31 a'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/escape.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Keep the Swift and Kotlin keyword lists as constant arrays in the file: Swift reserved words, Kotlin hard keywords.
- Every string function first throws `EscapeError` on a control character other than `\n`, `\r`, `\t`.
- `markdownInline`: replace each line break (`\r\n`, `\n` or `\r`) with one space; then put a backslash before every `` \ ` * _ [ ] ( ) < > # | & ! ~ ``; then, at the start of the string, put a backslash before a leading `-`, `+` or `=`, or before the `.` or `)` that follows leading digits.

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
- Test: `test/core/names.test.ts`, `test/core/registry.test.ts`

**Interfaces:**
- Consumes: `swiftIdentifier`, `kotlinIdentifier` (Task 6); `Platform` (Task 3); `readTextSafe` (Task 5), and `writeFileSafe` in the registry test.
- Produces:

```ts
// names.ts
export const TOKEN_NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;
export type DtcgType = 'color' | 'dimension' | 'fontFamily' | 'fontWeight' | 'duration' | 'cubicBezier' | 'number'
  | 'strokeStyle' | 'border' | 'transition' | 'shadow' | 'gradient' | 'typography';
export interface PlatformNames { web: string; ios: string; android: string }
export type NameToken = { name: string; type: DtcgType; tier?: 'semantic' | 'component' };   // tier feeds designMdSection
export function isValidTokenName(name: string): boolean;
export function platformNames(name: string, type: DtcgType, prefix: string): PlatformNames;   // throws Error: one segment, or type disagrees with the group
export class NameCollisionError extends Error {        // name = 'NameCollisionError'; default message names both tokens and the platform
  constructor(names: [string, string], platform: Platform | 'design-md', message?: string);
  readonly names: [string, string];
  readonly platform: Platform | 'design-md';
}
export function assertNoCollisions(tokens: NameToken[], prefix: string): void;   // web, ios, android, then checkDesignMdCollisions; first collision thrown
export function checkDesignMdCollisions(tokens: NameToken[]): void;              // throws NameCollisionError with platform 'design-md'
export function designMdName(name: string): string;   // spec §5.5: drop the first segment, dots → hyphens; throws Error for a one-segment name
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
  orphans?: string[];                       // listed outputs izzy-ds build kept and reported (Plan 1 Task 9; PR #14 Codex round 3), repo-relative POSIX
}
export const REGISTRY_PATH = 'tokens-dist/registry.json';
export class RegistryError extends Error {             // name = 'RegistryError'
  constructor(message: string);
}
export function loadRegistry(root: string): Promise<Registry>;
  // reads <root>/REGISTRY_PATH via readTextSafe and validates it with zod. `root` is the REGISTRY root:
  // join(repoRoot, homeLayout(config).registryRoot) (Task 9). A missing file rejects with the underlying
  // ENOENT error, not wrapped; invalid JSON or a schema mismatch rejects with RegistryError.
export function indexRegistry(r: Registry): Map<string, RegistryToken>; // keyed by every web/ios/android name and alias
```

- **Standard semantic vocabulary** (`src/core/standard-tokens.ts`; decided here, after the cross-plan review). These are the kit's standard semantic token names. Plan 3's foundations templates scaffold them, `adopt` suggests them when naming clusters, and `doctor` reports a missing **required** one. Plan 4's IZZY tokens follow them. Plan 6's Material 3 `'auto'` mapping may only name tokens from this list. Projects may add their own names; the list is a vocabulary, not a cage.

  ```ts
  export interface StandardToken {          // exact names only
    name: string; type: DtcgType; required: boolean;
    platform?: Platform;                    // set only on size.target.<p>: required only when <p> is in outputs
    purpose: string;                        // the Purpose text from the tables below, verbatim
  }
  export interface StandardGroup {
    prefix: string; type: DtcgType; purpose: string;
    separator: '.' | '-';                   // '-' for the six typography.* groups (typography.body-lg), '.' for the other four (space.inline.md)
  }                                         // open groups: prefix + separator + one extra segment
  export const STANDARD_TOKENS: readonly StandardToken[];   // the 40 tokens below, in table order
  export const STANDARD_GROUPS: readonly StandardGroup[];   // the 10 groups below, in table order
  export function standardMatch(name: string): { kind: 'token'; token: StandardToken } | { kind: 'group'; group: StandardGroup } | null;
  // exact STANDARD_TOKENS match first; otherwise a group match when name === prefix + separator + <one segment>,
  // the segment matching ^[a-z0-9]+$ for separator '-' and ^[a-z0-9]+(-[a-z0-9]+)*$ for '.'
  export function requiredStandardTokens(outputs: Platform[]): StandardToken[];
  // required tokens whose `platform` is unset or in `outputs`, in STANDARD_TOKENS order
  ```

  The `purpose` strings are kit documentation, not data: short, factual, copied verbatim from these tables.

  **From spec §5.2** (the 12 required names, and the optional categories the spec names: muted text, raised surfaces, the type ramp, spacing groups, motion):

  | Name | Kind | Type | Required | Purpose |
  |---|---|---|---|---|
  | `color.text.default` | token | `color` | yes | Default text colour on pages and surfaces |
  | `color.text.on-action` | token | `color` | yes | Text and icons on a `color.action.primary` fill |
  | `color.surface.page` | token | `color` | yes | Background of the page itself |
  | `color.action.primary` | token | `color` | yes | Fill of the main call to action |
  | `color.border.control` | token | `color` | yes | Border of form controls such as text fields and checkboxes |
  | `color.focus.ring` | token | `color` | yes | Colour of the keyboard focus indicator |
  | `color.status.error` | token | `color` | yes | Error text and invalid-field indicators |
  | `typography.body` | token | `typography` | yes | Running text |
  | `radius.control` | token | `dimension` | yes | Corner radius of buttons, fields and other controls |
  | `size.target.web` | token | `dimension` | yes, `platform: 'web'` | Minimum pointer target on web: 24 × 24 CSS px (WCAG 2.2 SC 2.5.8) |
  | `size.target.ios` | token | `dimension` | yes, `platform: 'ios'` | Minimum tap target on iOS: 44 × 44 pt (Apple Human Interface Guidelines) |
  | `size.target.android` | token | `dimension` | yes, `platform: 'android'` | Minimum touch target on Android: 48 × 48 dp (Material Design) |
  | `color.text.muted` | token | `color` | no | Secondary text: captions, hints, metadata |
  | `color.surface.raised` | token | `color` | no | Surfaces above the page: menus, popovers, dialogs |
  | `typography.display` | token | `typography` | no | Largest text, such as a hero heading |
  | `typography.headline` | token | `typography` | no | Page and section headings |
  | `typography.title` | token | `typography` | no | Titles of cards, dialogs and list items |
  | `typography.label` | token | `typography` | no | Text of buttons, tabs and form labels |
  | `typography.eyebrow` | token | `typography` | no | Short overline text above a heading |
  | `motion.easing.standard` | token | `cubicBezier` | no | Default easing curve for transitions |
  | `typography.display` | group | `typography` | no | Size variants of `typography.display`, such as `-lg`, `-md`, `-sm` |
  | `typography.headline` | group | `typography` | no | Size variants of `typography.headline`, such as `-lg`, `-md`, `-sm` |
  | `typography.title` | group | `typography` | no | Size variants of `typography.title`, such as `-lg`, `-md`, `-sm` |
  | `typography.body` | group | `typography` | no | Size variants of `typography.body`, such as `-lg`, `-md`, `-sm` |
  | `typography.label` | group | `typography` | no | Size variants of `typography.label`, such as `-lg`, `-md`, `-sm` |
  | `typography.eyebrow` | group | `typography` | no | Size variants of `typography.eyebrow`, such as `-lg`, `-md`, `-sm` |
  | `space.inline` | group | `dimension` | no | Horizontal gaps between items in a row |
  | `space.stack` | group | `dimension` | no | Vertical gaps between stacked items |
  | `space.inset` | group | `dimension` | no | Padding inside a container |
  | `motion.duration` | group | `duration` | no | Transition durations |

  **Kit decision (spec §5.2 allows optional names)**, all optional:

  | Name | Kind | Type | Purpose |
  |---|---|---|---|
  | `color.text.body` | token | `color` | Paragraph text, when it differs from `color.text.default` |
  | `color.text.link` | token | `color` | Inline link text |
  | `color.surface.default` | token | `color` | Background of cards and panels on the page |
  | `color.action.secondary` | token | `color` | Fill of secondary actions |
  | `color.action.tertiary` | token | `color` | Fill or text of low-emphasis actions |
  | `color.border.divider` | token | `color` | Lines that separate content |
  | `color.border.default` | token | `color` | Borders of cards and other surfaces |
  | `color.status.success` | token | `color` | Success messages and confirmations |
  | `radius.none` | token | `dimension` | No corner rounding |
  | `radius.xs` | token | `dimension` | Smallest step of the corner-radius scale |
  | `radius.sm` | token | `dimension` | Small step of the corner-radius scale |
  | `radius.md` | token | `dimension` | Medium step of the corner-radius scale |
  | `radius.lg` | token | `dimension` | Large step of the corner-radius scale |
  | `radius.xl` | token | `dimension` | Largest step of the corner-radius scale |
  | `radius.surface` | token | `dimension` | Corner radius of cards, sheets and dialogs |
  | `space.page.gutter` | token | `dimension` | Horizontal space between the screen edge and page content |
  | `size.control.height` | token | `dimension` | Height of buttons and single-line fields |
  | `size.nav.height` | token | `dimension` | Height of the navigation bar |
  | `focus.ring.width` | token | `dimension` | Thickness of the focus indicator |
  | `focus.ring.offset` | token | `dimension` | Gap between an element and its focus indicator |

- **Naming rules** (decided here; Plans 1, 4, 5 and 6 rely on them):
  - Web: `--<prefix>-<name with '.' → '-'>`, e.g. `color.text.default` → `--izzy-color-text-default`.
  - iOS, where `camel` means lowerCamel of the segments after the first, joined across `.` and `-`:
    - `color.*` → `Color.ds.<camel>`, e.g. `Color.ds.textDefault`
    - `typography.*` → `Font.ds.<camel>`
    - every other group → `DS.<Group>.<camel>`, where `<Group>` is the first segment in UpperCamel: `space.inline.md` → `DS.Space.inlineMd`, `radius.control` → `DS.Radius.control`
  - Android: `Ds<Group>.<camel>`, e.g. `color.text.default` → `DsColor.textDefault`, `space.inline.md` → `DsSpace.inlineMd`.
  - A `camel` part that would start with a digit is prefixed with the lowerCamel group name: `radius.2xl` → `DS.Radius.radius2xl` / `DsRadius.radius2xl`. The web name is unchanged (`--izzy-radius-2xl`).
  - The `camel` part is validated with `swiftIdentifier` (iOS) and `kotlinIdentifier` (Android), which throw `EscapeError` on a non-identifier. The returned names are never backticked: `radius.default` → `DS.Radius.default`. The plan that declares the symbol backticks the last segment there (Plan 5: `space.default` → ``static let `default` ``).
  - `type` must agree with the group: `color.*` needs type `color` and `typography.*` needs type `typography`, otherwise `platformNames` throws `Error` naming the token, its type and the expected type. Other groups take any type.
  - A name with only one segment, e.g. `brand`, is invalid for UI tokens: `platformNames` and `designMdName` throw `Error`.
  - `assertNoCollisions` checks the platforms in the order web, ios, android, design-md, and throws the first collision it finds.
  - `designMdSection` checks in this order: `tier === 'component'` → `components`; type `color` → `colors`; type `typography` → `typography`; name `radius.*` → `rounded`; name `space.*` → `spacing`; anything else → `null` (not projected). DESIGN.md collisions (spec §5.5) are checked only among tokens projected into the **same** section. `checkDesignMdCollisions` skips component-tier tokens: their `designMdName` drops only the first segment, so `button.background` and `card.background` would falsely collide. The `components` section is guarded instead by Plan 1's projection-specific `components.<component>.<prop>` check.

- [ ] **Step 1: Write the failing tests**

`test/core/names.test.ts`:

- `isValidTokenName` accepts `color.text.default`, `space.inline-md`; rejects `Color.x`, `color..x`, `color.`, `1color`, `color.text_default`.
- `platformNames('color.text.default','color','izzy')` deep-equals `{ web: '--izzy-color-text-default', ios: 'Color.ds.textDefault', android: 'DsColor.textDefault' }`.
- `platformNames('space.inline.md','dimension','izzy')` deep-equals `{ web: '--izzy-space-inline-md', ios: 'DS.Space.inlineMd', android: 'DsSpace.inlineMd' }`.
- `platformNames('typography.body','typography','izzy')` deep-equals `{ web: '--izzy-typography-body', ios: 'Font.ds.body', android: 'DsTypography.body' }`.
- `platformNames('radius.2xl','dimension','izzy')` deep-equals `{ web: '--izzy-radius-2xl', ios: 'DS.Radius.radius2xl', android: 'DsRadius.radius2xl' }`.
- `platformNames('radius.default','dimension','izzy')` deep-equals `{ web: '--izzy-radius-default', ios: 'DS.Radius.default', android: 'DsRadius.default' }` (no backticks, although `default` is a Swift keyword).
- `platformNames throws when the type disagrees with the group`: `('color.text.default','dimension','izzy')` and `('typography.body','fontFamily','izzy')` throw.
- `platformNames('brand','color','izzy')` throws (one segment); `designMdName('brand')` throws.
- `assertNoCollisions` throws `NameCollisionError` for `color.text.default` + `color.text-default` with `names` deep-equal to `['color.text.default', 'color.text-default']`, `platform === 'web'` (both are `--izzy-color-text-default`; web is checked first) and `name === 'NameCollisionError'`.
- `checkDesignMdCollisions` on its own: `designMdName('color.text.default') === designMdName('color.text-default')` (both `'text-default'`), and checking that pair throws `NameCollisionError` with `platform === 'design-md'`; `typography.label` (type `typography`) + `letter-spacing.label` (type `dimension`) don't throw, because the second isn't projected. Component-tier tokens are skipped: `button.background` + `card.background` and `button.primary.background` + `link.primary.background` (tier `component`) do not throw.
- `designMdName('color.text.default')` === `'text-default'`.
- `designMdSection`: `('button.primary.background','color','component')` → `'components'`; `('color.text.default','color','semantic')` → `'colors'`; `('typography.body','typography')` → `'typography'`; `('radius.control','dimension')` → `'rounded'`; `('space.inline.md','dimension')` → `'spacing'`; `('letter-spacing.label','dimension')` → `null`.
- `STANDARD_TOKENS` has 40 entries and `STANDARD_GROUPS` 10; every name and prefix is a valid token name; names are unique; every entry has a non-empty `purpose`. `STANDARD_TOKENS.filter((t) => t.required).map((t) => t.name).sort()` deep-equals `['color.action.primary', 'color.border.control', 'color.focus.ring', 'color.status.error', 'color.surface.page', 'color.text.default', 'color.text.on-action', 'radius.control', 'size.target.android', 'size.target.ios', 'size.target.web', 'typography.body']`. Exactly the three `size.target.<p>` entries have a `platform`, equal to `<p>`.
- `requiredStandardTokens`: `([])` gives the 9 required names without `size.target.*`; `(['web'])` adds only `size.target.web`; `(['web','ios','android'])` gives all 12.
- `standardMatch('space.inline.md')` is a group match, `standardMatch('space.inline.md.x')` is `null`, `standardMatch('typography.body')` is a token match, `standardMatch('typography.body-lg')` is a group match (prefix `typography.body`, separator `'-'`) and `standardMatch('typography.body.lg')` is `null`. A group segment has no stray hyphen: `standardMatch('space.inline.-')` and `standardMatch('space.inline.md-')` are `null`.
- The literal tables test also checks `separator`: `'-'` for the six `typography.*` groups, `'.'` for `space.inline`, `space.stack`, `space.inset` and `motion.duration`; every typography group `purpose` contains `-lg`, `-md`, `-sm`.

`test/core/registry.test.ts` (temp dir per test; the registry is a test input):

- `indexRegistry` finds a token by its CSS variable, its Swift name, its Kotlin name and its alias.
- `loadRegistry round-trips`: a `Registry` written with `writeFileSafe(root, REGISTRY_PATH, JSON.stringify(r))` loads deep-equal to `r`.
- `loadRegistry passes ENOENT through`: with no file it rejects with an error whose `code === 'ENOENT'` and which is not a `RegistryError`.
- `loadRegistry rejects bad content with RegistryError`: invalid JSON, and valid JSON with `version: 2`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/names.test.ts test/core/registry.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `names.ts`, `registry.ts` and `standard-tokens.ts`**

- `assertNoCollisions` calls `checkDesignMdCollisions` for the design-md step.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/core/names.test.ts test/core/registry.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/names.ts src/core/registry.ts src/core/standard-tokens.ts test/core/names.test.ts test/core/registry.test.ts
git commit -m "feat(core): add token naming, collision checks and registry type"
```

### Task 8: Seam types, adapter contract and compat manifest

These are the types Plans 1–6 meet at. Rendered check units are always named `<platform>:rendered:<Component>/<state>@<brand>,<appearance>,<direction>,<textSize>,<locale>[#<check>]` (Plan 2's `renderedUnitId` builds them). An adapter may split one state × configuration into several units by check (e.g. `#snapshot` carrying `requires: 'ci-environment'` while `#a11y` runs everywhere), and then sets `Finding.render.check` to the same name. Any other shape caches but never prunes from the baseline. They are types only, apart from `defineAdapter`, the compat functions and `packageRoot`, so every stream can start against them at once.

**Files:**
- Create: `src/core/seams.ts`, `src/core/adapter.ts`, `src/core/compat.ts`, `src/core/package-root.ts`, `compat.json`, `src/adapters/index.ts`, `src/build/generators.ts`, `src/check/core-checks.ts`, `src/core/token-resolvers.ts`
- Test: `test/core/compat.test.ts`, `test/core/adapter.test.ts`, `test/core/package-root.test.ts`

Four registries start empty here, and each later plan appends to them (Task 9 adds a fifth, `trustExecutables`):

- `src/adapters/index.ts` exports `export const adapters: Adapter[] = [];`. Plans 4–6 each add one entry.
- `src/build/generators.ts` exports `export const generators: Generator[] = [];`.
- `src/check/core-checks.ts` exports `export const coreChecks: CoreCheck[] = [];`.
- `src/core/token-resolvers.ts` exports `export type TokenResolver = (root: string, config: Config) => Promise<ResolvedSet>;` and `export const tokenResolvers: TokenResolver[] = [];`. Plan 1 lists exactly one resolver; Plan 2's attestations read resolved token values through it.

Plans read adapters, generators, core checks, token resolvers and trusted executables only through these arrays, never by importing another plan's module directly. That's what lets the streams run in parallel. Each plan registers by editing the array literal in its own one-line change: the registry file imports the plan's exported item and lists it. Importing a module never registers anything, and no module imports a registry file it is listed in, so there is no import cycle.

Plan 1's entries (Plan 1 adds them; Plan 0 ships the arrays empty), recorded here because the registry files import these exports:

- `src/core/token-resolvers.ts` lists `tokenSourceResolver` (from `src/tokens/resolve.ts`).
- `src/build/generators.ts` lists `tokensGenerator`.
- `src/check/core-checks.ts` lists Plan 1's five core checks: `tokenSourceCheck` (`tokens-source`), `freshnessCheck` (`freshness`), `expectedOutputCheck` (`tokens-expected-output`), `contrastCheck` (`tokens-contrast`) and `designMdCheck` (`tokens-design-md`).

Expect trivial rebase conflicts on these five files (`src/adapters/index.ts`, `src/build/generators.ts`, `src/check/core-checks.ts`, `src/core/token-resolvers.ts`, `src/core/trust-executables.ts`) and on `src/cli/program.ts`, where each plan adds one `register` line. Plan 0 has no emptiness tests for any registry, so a later plan's entry never breaks a Plan 0 test.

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

// Which files and components a check run covers (adapter.ts imports it from here)
export type CheckScope = { all: true } | { all: false; files: string[]; components: string[] };

// Core checks (Plan 2's orchestrator runs every registered core check;
// Plan 1 registers tokens-source, freshness, tokens-expected-output, tokens-contrast and tokens-design-md;
// Plan 2 registers spec integrity + attestations)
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
import type { CheckScope, InstallContext, PlanStep, PlatformTokenOutput, ScanSection, Spec } from './seams.js';
// one-way: seams.ts never imports adapter.ts. Config, Registry, Tier, Stage, CheckUnitResult and Platform come from their own modules.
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
  toolVersions(root: string, stages?: readonly Stage[]): Promise<Record<string, string | null>>;  // a key for EVERY tool it drives; null = not installed
                                                 // stages: the adapter stages the run selects (runCheck passes them); a tool only one stage
                                                 // drives is asked for only when that stage runs; undefined = every stage, the contract before
                                                 // the parameter (controller waiver, W1 Next.js run L5)
  run(ctx: AdapterContext<O>, stage: 'source' | 'rendered'): Promise<CheckUnitResult[]>;
  tokenUsage(ctx: AdapterContext<O>, files: string[]): Promise<Record<string, string[]>>;  // file → registry token names referenced
  dependencies(ctx: AdapterContext<O>, files: string[]): Promise<Record<string, string[]> | null>; // file → import closure; null = can't resolve (spec §7.1)
  scan(root: string): Promise<ScanSection>;                                      // read-only, for `adopt`
  installSteps(ctx: InstallContext): Promise<PlanStep[]>;
}
export function defineAdapter<O>(a: Adapter<O>): Adapter<O>;      // identity helper for type inference

// compat.ts
export interface Compat { izzyDs: string; tools: Record<string, string> }   // izzyDs = package.json version; tool name → exact version
export interface CompatIssue { tool: string; expected: string; installed: string | null }
export function loadCompat(): Promise<Compat>;                   // reads <packageRoot()>/compat.json
export function compareTools(installed: Record<string, string | null>, compat: Compat, tools: string[]): CompatIssue[];
  // throws Error('tool not in compat: <name>') for a requested tool missing from compat.tools

// package-root.ts — the only place the kit finds its own files (Plans 3, 5, 6 call it; nothing else resolves import.meta.url)
export function packageRoot(from?: string): string;
  // walks up from `from` (default: the directory of this module, via import.meta.url) to the nearest directory whose
  // package.json has "name": "izzy-ds", and returns it as an absolute path; works from src/ and dist/.
  // Throws Error('izzy-ds package root not found from <from>') at the filesystem root.
```

- `compat.json` holds `"izzyDs": "0.0.0"` (always equal to `package.json`'s `version`) and these exact tool versions:
  - `style-dictionary` 5.7.1, `@google/design.md` 0.4.0, `impeccable` 4.7.0
  - `stylelint` 17.16.0, `stylelint-declaration-strict-value` 1.12.1, `eslint-plugin-lingui` 0.16.0, `eslint-plugin-i18next` 6.1.5, `eslint-plugin-jsx-a11y` 6.10.2, `eslint-plugin-jsx-a11y-x` 0.2.0, `@axe-core/playwright` 4.14.0, `@playwright/test` 1.64.1
  - `swiftlint` 0.65.1, `swift-snapshot-testing` 1.19.7
  - `detekt` 1.23.8, `roborazzi` 1.77.0

  These versions were verified on 2026-10-26 by the planning research. Plans 4–6 own their entries and may correct them, citing a source.

- [ ] **Step 1: Write the failing tests**

- `compareTools` returns `[]` when every listed tool matches exactly.
- `compareTools` returns `{ tool:'stylelint', expected:'17.16.0', installed:'17.15.0' }` for a mismatch, and `installed: null` both for a key whose value is `null` and for an absent key.
- `compareTools` ignores tools not in its `tools` argument.
- `compareTools` throws `Error('tool not in compat: no-such-tool')` when `tools` includes `'no-such-tool'` (test input) and `compat.tools` has no such key.
- `loadCompat()` returns an object whose `tools['style-dictionary']` is `'5.7.1'` and whose `izzyDs` equals `package.json`'s `version`.
- `adapter.test.ts`: a stub adapter implementing every method, with its own small zod schemas (test inputs):
  - `defineAdapter(stub) === stub`.
  - `adapters.push(defineAdapter(stub))` type-checks. Write it inside a function the test never calls, so the shared array is not mutated at run time; `tsc` in Step 4 enforces it.
  - `expectTypeOf` for `run`'s return type, `Promise<CheckUnitResult[]>`, and for `dependencies`' return type, `Promise<Record<string, string[]> | null>`.
- `package-root.test.ts`:
  - `packageRoot()` returns a directory whose `package.json` has `name` `izzy-ds` (this repo, so it equals `realpathSync(process.cwd())` when Vitest runs from the repo root).
  - `packageRoot(<tmp>/a/b)` returns `<tmp>` when `<tmp>/a/package.json` has `name` `other` and `<tmp>/package.json` has `name` `izzy-ds` (test inputs; the nearer, wrongly named package is skipped).
  - `packageRoot(<tmp>)` with no `izzy-ds` package.json above it throws.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/compat.test.ts test/core/adapter.test.ts test/core/package-root.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `loadCompat` reads `compat.json` from `packageRoot()`, so it works from `dist/` too.

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/seams.ts src/core/adapter.ts src/core/compat.ts src/core/package-root.ts compat.json src/adapters/index.ts src/build/generators.ts src/check/core-checks.ts src/core/token-resolvers.ts test/core/compat.test.ts test/core/adapter.test.ts test/core/package-root.test.ts
git commit -m "feat(core): add seam types, adapter contract, compat manifest and package root"
```

### Task 9: Shared layout, native verification and the trust-executables registry

These seams came out of the cross-plan review. Several plans need them, so they live here and no plan imports another plan's module for them. (`packageRoot` moved to Task 8, where `loadCompat` first needs it; its file is still `src/core/package-root.ts`.)

**Files:**
- Create: `src/core/layout.ts`, `src/core/native.ts`, `src/core/trust-executables.ts`
- Test: `test/core/layout.test.ts`, `test/core/native.test.ts`

**Interfaces:**
- Consumes: `Config` (Task 4), `sha256`, `resolveInside`, `readTextSafe`, `readBytesSafe`, `UnsafePathError` (Task 5), `NativeManifest`, `packageRoot` (Task 8).
- Produces:

```ts
// layout.ts — the single place the home/consumer layout lives (Plans 1, 2, 3, 5, 6 read it)
export interface HomeLayout {
  specs: string; foundations: string; product: string; design: string; registryRoot: string; tokens: string;
  sidecar: string;                    // the impeccable sidecar (spec §5.4, §9.4)
}
export const HOME_DIR = '.izzy-ds/home';
export function homeLayout(config: Pick<Config, 'role'>): HomeLayout;

// native.ts
export class NativeIntegrityError extends Error {      // name = 'NativeIntegrityError'; default message names the path
  constructor(path: string, message?: string);
  readonly path: string;
}
export function loadNativeManifest(pkgRoot?: string): Promise<NativeManifest>;           // <pkgRoot>/native-dist/manifest.json: lstat (no symlink, regular file only), then readTextSafe (contained, no-follow); pkgRoot defaults to packageRoot()
export function verifiedNativePath(rel: string, pkgRoot?: string): Promise<string>;
  // absolute path; throws NativeIntegrityError when `rel` is missing from the manifest, missing on disk, a symlink,
  // not a regular file, or its digest differs. Callers must run the returned path immediately: the hook re-verifies before every run (spec §9.6).

// trust-executables.ts — Plans 5 and 6 append; Plan 3's trust store and hook read it
export interface TrustedExecutable { path: string; expected?: string }   // expected = pinned 'sha256:<hex>' when known (cached tool JARs)
export type TrustExecutableResolver = (root: string, config: Config) => Promise<TrustedExecutable[]>;
export const trustExecutables: TrustExecutableResolver[] = [];
```

- `homeLayout`:
  - Roles `home` and `both`: `{ specs: 'specs', foundations: 'specs/foundations', product: 'PRODUCT.md', design: 'DESIGN.md', registryRoot: '.', tokens: 'tokens', sidecar: '.impeccable/design.json' }`.
  - Role `consumer`: `{ specs: '.izzy-ds/home/specs', foundations: '.izzy-ds/home/specs/foundations', product: '.izzy-ds/home/PRODUCT.md', design: '.izzy-ds/home/DESIGN.md', registryRoot: '.izzy-ds/home', tokens: '.izzy-ds/home/tokens', sidecar: '.izzy-ds/home/.impeccable/design.json' }`.
  - Platform token outputs live under `<registryRoot>/tokens-dist/` (each adapter documents its own subpath).
  - `loadRegistry` (Task 7) takes `join(repoRoot, homeLayout(config).registryRoot)`.
- `trustExecutables` is the fifth registry (Task 8's rule applies). Plan 0 has no emptiness test for it, or for any registry.
- `loadNativeManifest` validates the file with zod: `{ version: 1, files: Record<string, 'sha256:<64 hex>'> }`. It first `lstat`s `native-dist/manifest.json`. That refuses any symlinked manifest, even one pointing inside the package, and anything that isn't a regular file (a FIFO would block the read). `readTextSafe(pkgRoot, 'native-dist/manifest.json')` then reads it contained, so a manifest reached through a `native-dist` symlink that leaves the package is refused too. A symlink, a non-regular file, an escape, a read failure, invalid JSON or a schema mismatch throws `NativeIntegrityError` with path `native-dist/manifest.json`.
- `verifiedNativePath` order: look `rel` up in the manifest; `lstat` `join(pkgRoot, rel)` (missing, a symlink, or not a regular file → `NativeIntegrityError`, so a FIFO is never opened); read the bytes with `readBytesSafe(pkgRoot, rel)`, which resolves with `resolveInside` and opens `O_RDONLY | O_NOFOLLOW` (a `rel` escaping the package rejects with `UnsafePathError`, unwrapped; a symlink swapped in after the `lstat` is refused); compare `sha256` of those bytes with the manifest digest. Hashing never goes through a plain `readFile`. The verify-then-exec gap stays documented.

- [ ] **Step 1: Write the failing tests**

- `homeLayout` deep-equals the exact objects above for `both` and for `consumer`, and `homeLayout({ role: 'home' })` equals the `both` object.
- `verifiedNativePath` returns the absolute path for a manifest entry whose digest matches (temp package dir with a test-input file and manifest).
- It throws `NativeIntegrityError` with `path === rel` and `name === 'NativeIntegrityError'` when the file is not in the manifest, when it's missing on disk, and when one byte changes.
- It throws `NativeIntegrityError` when the listed file is a symlink, even to a file with the right digest (`it.skipIf(process.platform === 'win32')`).
- It throws `NativeIntegrityError` with the message `"<rel>" is not a regular file` when the listed file is a directory, and when it is a FIFO (made with `mkfifo`; `it.skipIf(process.platform === 'win32')`), without opening it.
- `loadNativeManifest` throws `NativeIntegrityError` with path `native-dist/manifest.json` for invalid JSON and for `{ "version": 2, "files": {} }`.
- It throws the same error when `native-dist/manifest.json` is a symlink to a valid manifest outside the package, or to one inside it (`it.skipIf(process.platform === 'win32')`).
- It throws the same error, with the message `native-dist/manifest.json is not a regular file`, when the manifest is a directory or a FIFO (the FIFO case skipped on win32).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/core/layout.test.ts test/core/native.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the three modules**

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/layout.ts src/core/native.ts src/core/trust-executables.ts test/core/layout.test.ts test/core/native.test.ts
git commit -m "feat(core): add shared layout, native verification and trust registry"
```
