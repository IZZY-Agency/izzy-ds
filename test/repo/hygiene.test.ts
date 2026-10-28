// test/repo/hygiene.test.ts
import { readdirSync, readFileSync } from 'node:fs';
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
const WRITE_APIS = ['writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename', 'mkdir', 'rm', 'unlink'];
const FS_IMPORT = /import\s+([^;]+?)\s+from\s+['"](?:node:)?fs(?:\/promises)?['"]/g;

// True when the source imports a write API (with or without the `Sync` suffix) from node:fs or node:fs/promises,
// by name, or through a namespace/default binding (or `promises`) that is then used as `<binding>.<api>`.
function importsWriteApi(src: string): boolean {
  const isWrite = (name: string) => WRITE_APIS.includes(name.replace(/Sync$/, ''));
  for (const [, clause] of src.matchAll(FS_IMPORT)) {
    const bindings: string[] = [];
    const named = clause.match(/\{([^}]*)\}/);
    for (const part of named ? named[1].split(',') : []) {
      const [imported, local = imported] = part.trim().split(/\s+as\s+/);
      if (imported && isWrite(imported)) return true;
      if (imported === 'promises') bindings.push(local);
    }
    const ns = clause.replace(/\{[^}]*\}/, '').match(/(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)/);
    if (ns) bindings.push(ns[1]);
    for (const b of bindings)
      for (const m of src.matchAll(new RegExp(`\\b${b.replace('$', '\\$')}\\.(?:promises\\.)?([A-Za-z]+)`, 'g')))
        if (isWrite(m[1])) return true;
  }
  return false;
}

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
    expect(Object.keys(wf.on)).toContain('pull_request');
    expect(Object.keys(wf.on)).not.toContain('pull_request_target');
    expect(wf.permissions).toEqual({ contents: 'read' });
    for (const job of jobs) if ('permissions' in job) expect(job.permissions).toEqual({ contents: 'read' });
  });
  it('never persists checkout credentials', () => {
    for (const job of jobs)
      for (const step of job.steps ?? [])   // a reusable-workflow job has no steps
        if (String(step.uses ?? '').startsWith('actions/checkout@')) expect(step.with?.['persist-credentials']).toBe(false);
  });
  it('pins every package.json dependency exactly', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies])
      for (const [name, v] of Object.entries<string>(deps ?? {})) expect(`${name}@${v}`).not.toMatch(/@[\^~]/);
  });
  it('imports node:fs write APIs only in allowlisted files', () => {
    // test inputs for the scanner itself
    expect(importsWriteApi("import { writeFile } from 'node:fs/promises';")).toBe(true);
    expect(importsWriteApi("import { mkdirSync as m } from 'node:fs';")).toBe(true);
    expect(importsWriteApi("import * as fs from 'node:fs';\nfs.renameSync(a, b);")).toBe(true);
    expect(importsWriteApi("import { promises as p } from 'node:fs';\np.rm(a);")).toBe(true);
    expect(importsWriteApi("import { readFile, lstat } from 'node:fs/promises';")).toBe(false);
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f.split('\\').join('/')}`);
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
