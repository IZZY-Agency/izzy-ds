// test/repo/hygiene.test.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const raw = readFileSync('.github/workflows/ci.yml', 'utf8');
const wf = parse(raw);
const jobs = Object.values<any>(wf.jobs);
const isLocal = (u: string) => u.startsWith('./');
const uses = (JSON.stringify(wf).match(/"uses":"[^"]+"/g) ?? []).map((u) => u.slice(8, -1)).filter((u) => !isLocal(u));

// Files allowed to import a node:fs write API. One entry per line: the path, then `// <reason>`.
const WRITE_ALLOWLIST = [
  'src/core/safe-fs.ts', // the contained, atomic writer every repo write goes through (spec §9.6)
];
// Every node:fs API that creates, changes or removes something. `open`/`openSync` stay allowed: reads use them.
const WRITE_BASE = ['writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename', 'mkdir', 'rm', 'unlink',
  'cp', 'rmdir', 'mkdtemp', 'symlink', 'link', 'truncate', 'chmod', 'chown', 'utimes', 'write'];
const WRITE_APIS = WRITE_BASE.flatMap((n) => [n, `${n}Sync`]);
const FS_MOD = String.raw`['"](?:node:)?fs(?:\/promises)?['"]`;
const FS_IMPORT = new RegExp(String.raw`import\s+([^;'"]+?)\s+from\s+${FS_MOD}`, 'g');
const FS_EXPORT = new RegExp(String.raw`export\s+(\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?from\s+${FS_MOD}`, 'g');
const FS_LOAD = new RegExp(
  String.raw`(?:(?:const|let|var)\s+([^=;]+?)\s*=\s*)?(?:await\s+)?(?:require|import)\(\s*${FS_MOD}\s*\)`, 'g');
const esc = (s: string) => s.replace(/[$]/g, '\\$&');

// True when the source reaches a write API (with or without the `Sync` suffix) of node:fs or node:fs/promises:
// through a static import, `export ... from`, `require()` or dynamic `import()`; by name, through a
// namespace/default binding (or `promises`) used as `<binding>.<api>`, or by destructuring such a binding.
function importsWriteApi(src: string): boolean {
  const isWrite = (name: string) => WRITE_APIS.includes(name);
  const bindings = new Set<string>();
  // `{ a, b as c }` or `{ a, b: c }` -> true when a write API is named; `promises` becomes a binding.
  const scanNames = (list: string): boolean => {
    for (const part of list.split(',')) {
      const [imported, local = imported] = part.trim().split(/\s+as\s+|\s*:\s*/);
      if (imported && isWrite(imported)) return true;
      if (imported === 'promises') bindings.add(local);
    }
    return false;
  };
  const scanClause = (clause: string): boolean => {
    const named = clause.match(/\{([^}]*)\}/);
    if (named && scanNames(named[1])) return true;
    const ns = clause.replace(/\{[^}]*\}/, '').match(/(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)/);
    if (ns) bindings.add(ns[1]);
    return false;
  };
  for (const [, clause] of src.matchAll(FS_IMPORT)) if (scanClause(clause)) return true;
  for (const [, what] of src.matchAll(FS_EXPORT)) if (what === '*' || scanNames(what.slice(1, -1))) return true;
  for (const m of src.matchAll(FS_LOAD)) {
    if (m[1]) { if (scanClause(m[1])) return true; continue; }
    // no declared binding: `require('fs').rm(...)`, `(await import('fs')).rm(...)`, `import('fs').then(...)`
    const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 200);
    if (new RegExp(`\\b(?:${WRITE_APIS.join('|')})\\b`).test(rest)) return true;
  }
  // follow aliases and destructuring until no new binding appears
  for (let size = -1; size !== bindings.size; ) {
    size = bindings.size;
    for (const b of [...bindings]) {
      const base = `${esc(b)}(?:\\.promises)?(?![\\w$.])`;
      for (const m of src.matchAll(new RegExp(`(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*${base}`, 'g')))
        if (scanNames(m[1])) return true;
      for (const m of src.matchAll(new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${base}`, 'g')))
        bindings.add(m[1]);
    }
  }
  for (const b of bindings)
    for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${esc(b)}\\.(?:promises\\.)?([A-Za-z]+)`, 'g')))
      if (isWrite(m[1])) return true;
  return false;
}

// An exact version: no range, tag, wildcard, `||`, git or github spec.
const isExactPin = (v: string) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v);

// The trigger names of a workflow's `on:`, whether it is a string, an array or a map.
const triggersOf = (on: unknown): string[] =>
  typeof on === 'string' ? [on] : Array.isArray(on) ? on.map(String) : Object.keys((on ?? {}) as object);

const CREDITED = ['Hardik Pandya', 'impeccable', 'Paul Bakaus', 'ehmo', 'Google Labs', 'DESIGN.md', 'W3C Design Tokens Community Group',
  'Design Tokens Format Module 2025.10', 'Design Tokens Resolver Module 2025.10', 'Style Dictionary', 'Buoy', 'VoltAgent',
  'awesome-design-md', 'Open Design', 'Apache-2.0'];

describe('repo hygiene', () => {
  it('pins every action to a full commit SHA, with the tag in a trailing comment', () => {
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
    for (const line of raw.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l) && !/uses:\s*\.\//.test(l)))
      expect(line).toMatch(/uses: \S+@[0-9a-f]{40} # \S+/);
  });
  it('runs PR checks read-only, on pull_request only', () => {
    expect(triggersOf(wf.on)).toContain('pull_request');
    expect(triggersOf(wf.on)).not.toContain('pull_request_target');
    // test inputs for the trigger reader
    expect(triggersOf('push')).toEqual(['push']);
    expect(triggersOf(['push', 'pull_request_target'])).toContain('pull_request_target');
    expect(wf.permissions).toEqual({ contents: 'read' });
    for (const job of jobs) if ('permissions' in job) expect(job.permissions).toEqual({ contents: 'read' });
  });
  it('never persists checkout credentials', () => {
    const checkouts = jobs.flatMap((job) => job.steps ?? [])   // a reusable-workflow job has no steps
      .filter((step: any) => String(step.uses ?? '').startsWith('actions/checkout@'));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const step of checkouts) expect(step.with?.['persist-credentials']).toBe(false);
  });
  it('pins every package.json dependency exactly', () => {
    // test inputs for the pin check
    for (const ok of ['1.2.3', '0.0.0', '5.0.0-beta.1']) expect(isExactPin(ok), ok).toBe(true);
    for (const bad of ['*', 'latest', '^1.2.3', '~1.2.3', '1.x', '1', '>=1.0.0', '1.2.3 || 2.0.0', 'git+https://x/y.git', 'github:a/b', ''])
      expect(isExactPin(bad), bad).toBe(false);
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies])
      for (const [name, v] of Object.entries<string>(deps ?? {})) expect(isExactPin(v), `${name}@${v}`).toBe(true);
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
    ];
    const no = [
      "import { readFile, lstat } from 'node:fs/promises';",
      "import { openSync, readFileSync } from 'node:fs';",
      "const fs = require('node:fs');\nfs.readFileSync(a);",
      "const { readFile } = require('fs/promises');",
      "const { readdir } = await import('node:fs/promises');",
      "import('fs').then((m) => m.readFileSync(a));",
      "export { readFile } from 'node:fs/promises';",
      "import fs from 'node:fs';\nconst { stat } = fs.promises;",
      "import path from 'node:path';\nconst writeFile = 1;\npath.rm(a);",
      "const x = require('./fs');\nx.writeFile(a);",
    ];
    for (const src of yes) expect(importsWriteApi(src), src).toBe(true);
    for (const src of no) expect(importsWriteApi(src), src).toBe(false);
    // semicolon-free code: the import clause must not run across two imports
    expect(importsWriteApi("import { readFile } from 'node:fs/promises'\nimport { rm } from './local'")).toBe(false);
    expect(importsWriteApi("import { x } from './local'\nimport { readFile } from 'node:fs/promises'\nconst rm = 1")).toBe(false);
    expect(importsWriteApi("import { a } from './a'\nimport { rm } from 'node:fs/promises'")).toBe(true);
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((f) => `src/${f.split('\\').join('/')}`)
      .filter((f) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && statSync(f).isFile());
    expect(files.filter((f) => !WRITE_ALLOWLIST.includes(f) && importsWriteApi(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('credits every project named in the spec, in CREDITS.md and the README', () => {
    for (const file of ['CREDITS.md', 'README.md']) {
      const text = readFileSync(file, 'utf8');
      for (const name of CREDITED) expect(text, `${file}: ${name}`).toContain(name);
    }
  });
  it('is MIT licensed to IZZY Agency', () => {
    expect(readFileSync('LICENSE', 'utf8')).toMatch(/MIT License[\s\S]*Copyright \(c\) 2026 IZZY Agency/);
  });
});
