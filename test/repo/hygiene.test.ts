// test/repo/hygiene.test.ts
import { readdirSync, readFileSync, statSync } from 'node:fs';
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
// Every node:fs API that creates, changes or removes something, and `open`: a FileHandle or fd can write, and reads
// outside safe-fs use readFile, readdir, lstat, stat, realpath and existsSync, never open.
const WRITE_BASE = ['writeFile', 'appendFile', 'createWriteStream', 'copyFile', 'rename', 'mkdir', 'rm', 'unlink',
  'cp', 'rmdir', 'mkdtemp', 'symlink', 'link', 'truncate', 'chmod', 'chown', 'utimes', 'write', 'open', 'writev',
  'lchown', 'lutimes', 'lchmod', 'fchmod', 'fchown', 'futimes', 'ftruncate'];
const WRITE_APIS = [...WRITE_BASE.flatMap((n) => [n, `${n}Sync`]), 'WriteStream'];
const isWrite = (name: string) => WRITE_APIS.includes(name);
const FS_MOD = String.raw`['"\`](?:node:)?fs(?:\/promises)?['"\`]`;
const FS_IMPORT = new RegExp(String.raw`import\s+([^;'"\`]+?)\s+from\s+${FS_MOD}`, 'g');
const FS_EXPORT = new RegExp(String.raw`export\s+(\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?from\s+${FS_MOD}`, 'g');
// Banned outright outside WRITE_ALLOWLIST, even for a read API: static imports are the house style, and what a
// dynamically imported module is used for can't be followed.
const FS_DYNAMIC = new RegExp(String.raw`\bimport\s*\(\s*${FS_MOD}\s*\)`);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // for use inside a RegExp

// Index of the quote that closes the string literal opening at `src[at]`.
function endOfString(src: string, at: number): number {
  for (let i = at + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === src[at]) return i;
  }
  return src.length;
}
// Index of the `/` that closes the regex literal opening at `src[at]` (a `/` inside `[...]` or after `\` doesn't);
// `at` itself when the line ends first, i.e. it was a division after all.
function endOfRegex(src: string, at: number): number {
  for (let i = at + 1, inClass = false; i < src.length && src[i] !== '\n'; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '[') inClass = true;
    else if (src[i] === ']') inClass = false;
    else if (src[i] === '/' && !inClass) return i;
  }
  return at;
}
// `src` with each `//` and `/* */` comment replaced by one space. String, template and regex literals are copied
// as they are, so a `//` in 'https://x' or in /\/\// is not a comment. A `/` starts a regex literal where an
// expression can start: at the beginning, after an operator or opening bracket, or after a keyword like `return`.
function stripComments(src: string): string {
  let out = '';
  for (let i = 0; i < src.length; ) {
    const c = src[i]!;
    if (c === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? src.length : nl;
      out += ' ';
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      out += ' ';
      continue;
    }
    let next = i + 1;
    if (`'"\``.includes(c)) next = endOfString(src, i) + 1;
    else if (c === '/') {
      const before = out.trimEnd();
      if (before === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(before) ||
        /(?<![\w$])(?:return|typeof|instanceof|case|do|else|in|of|void|yield|await|delete|throw|new)$/.test(before))
        next = endOfRegex(src, i) + 1;
    }
    out += src.slice(i, next);
    i = next;
  }
  return out;
}
// Index just past the bracket that closes the one at `src[at]`, skipping string literals; -1 when it never closes.
function closing(src: string, at: number): number {
  for (let i = at, depth = 0; i < src.length; i++) {
    const c = src[i]!;
    if (`'"\``.includes(c)) i = endOfString(src, i);
    else if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c) && --depth === 0) return i + 1;
  }
  return -1;
}
// `s` split at each `sep` outside brackets and string literals.
function splitTop(s: string, sep: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let i = 0, depth = 0; i < s.length; i++) {
    const c = s[i]!;
    if (`'"\``.includes(c)) i = endOfString(s, i);
    else if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    else if (c === sep && depth === 0) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  return [...parts, s.slice(from)];
}
// The member chain starting at `src[at]` (`.x`, `?.x`, `['x']`) on a value that holds node:fs: 'write' when it
// reaches a write API, 'fs' when it ends still holding node:fs (itself, `promises` or `default`), else 'other'.
function memberChain(src: string, at: number): 'write' | 'fs' | 'other' {
  const member = /\s*(?:\??\.\s*([A-Za-z_$][\w$]*)|(?:\?\.\s*)?\[\s*(['"`])([\w$]+)\2\s*\])/y;
  member.lastIndex = at;
  for (let m; (m = member.exec(src)); ) {
    const name = m[1] ?? m[3]!;
    if (isWrite(name)) return 'write';
    if (name !== 'promises' && name !== 'default') return 'other';
  }
  return 'fs';
}

// Every call that loads an fs module the way `require(<fs module>)` does: `require()`, `process.getBuiltinModule()`,
// `createRequire(...)()` and a name declared as `createRequire(...)`. `index` is where the callee starts, `end`
// is just past the call.
function fsLoads(src: string): { index: number; end: number }[] {
  const arg = new RegExp(String.raw`\s*\(\s*${FS_MOD}\s*\)`, 'y');
  const argEnd = (at: number) => { arg.lastIndex = at; return arg.exec(src) ? arg.lastIndex : -1; };
  const aliases = [...src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=\s*createRequire\s*\(/g)]
    .map((m) => `|${esc(m[1]!)}`).join('');
  const callee = new RegExp(String.raw`(?<![\w$])(?:require|(?:process\s*\??\.\s*)?getBuiltinModule${aliases})(?![\w$])`, 'g');
  const loads: { index: number; end: number }[] = [];
  for (const m of src.matchAll(callee)) {
    const end = argEnd(m.index + m[0].length);
    if (end !== -1) loads.push({ index: m.index, end });
  }
  for (const m of src.matchAll(/(?<![\w$])createRequire\s*\(/g)) {
    const close = closing(src, m.index + m[0].length - 1);
    const end = close === -1 ? -1 : argEnd(close);
    if (end !== -1) loads.push({ index: m.index, end });
  }
  return loads;
}

// True when the source reaches a write API (with or without the `Sync` suffix) of node:fs or node:fs/promises:
// through a static import, `export ... from` or a require-like load (fsLoads); by name, through a namespace/default
// binding (or `promises`, `default`, a `...rest`) used as `<binding>.<api>`, or by destructuring, nested to any
// depth. Any dynamic `import()` of an fs module counts too, whatever it reads (FS_DYNAMIC). Comments are stripped
// first: one can neither hide an import nor fail code that only mentions one.
function importsWriteApi(code: string): boolean {
  const src = stripComments(code);
  if (FS_DYNAMIC.test(src)) return true;
  const bindings = new Set<string>();
  const bind = (name: string) => { if (/^[A-Za-z_$][\w$]*$/.test(name.trim())) bindings.add(name.trim()); };
  // The inside of `{ ... }` taken from a value that holds node:fs (import braces or a destructuring pattern):
  // true when a key at any depth is a write API. `promises`/`default` taken whole and `...rest` become bindings.
  const scanPattern = (inner: string): boolean => {
    for (const raw of splitTop(inner, ',')) {
      const part = raw.trim().replace(/^type\s+/, '');
      if (part.startsWith('...')) { bind(part.slice(3)); continue; }
      const as = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(part); // import { a as b }
      const [key, ...value] = as ? [as[1]!, as[2]!] : splitTop(part, ':'); // { a: b }, { a: { ... } }, { a = d }
      const name = splitTop(key!, '=')[0]!.trim().replace(/^\[\s*(.*?)\s*\]$/, '$1').replace(/^(['"`])(.*)\1$/, '$2');
      if (isWrite(name)) return true;
      const target = splitTop(value.length > 0 ? value.join(':') : key!, '=')[0]!.trim();
      if (target.startsWith('{')) { if (scanPattern(target.slice(1, closing(target, 0) - 1))) return true; }
      else if (name === 'promises' || name === 'default') bind(target);
    }
    return false;
  };
  for (const [, clause] of src.matchAll(FS_IMPORT)) {
    const open = clause!.indexOf('{');
    const end = open === -1 ? -1 : closing(clause!, open);
    if (open !== -1 && scanPattern(clause!.slice(open + 1, end - 1))) return true;
    const outside = open === -1 ? clause! : clause!.slice(0, open) + clause!.slice(end);
    for (const b of outside.split(',')) bind(b.replace(/^\s*(?:type\s+)?(?:\*\s*as\s+)?/, '')); // fs, * as fs
  }
  // re-exporting a write API, or `promises`/`default` whole, hands it to other modules
  for (const [, what] of src.matchAll(FS_EXPORT)) {
    if (what === '*') return true;
    for (const part of what!.slice(1, -1).split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!;
      if (isWrite(name) || name === 'promises' || name === 'default') return true;
    }
  }
  // `const|let|var <pattern or name> [: Type] = [await] <value>`
  const decls: { target: string; at: number }[] = [];
  for (const m of src.matchAll(/\b(?:const|let|var)\s+/g)) {
    const from = m.index + m[0].length;
    const end = src[from] === '{' ? closing(src, from) : from + (/^[A-Za-z_$][\w$]*/.exec(src.slice(from))?.[0].length ?? 0);
    if (end <= from) continue;
    const eq = /\s*(?::[^=;]*)?=(?![=>])\s*(?:await\s+)?/y;
    eq.lastIndex = end;
    if (eq.exec(src)) decls.push({ target: src.slice(from, end), at: eq.lastIndex });
  }
  // A require-like load of an fs module that no declaration takes: judged by the members read off it; handed on
  // whole (`run(require('fs'))`), it can't be followed, so it counts.
  const loads = fsLoads(src);
  const declared = new Set(decls.map((d) => d.at));
  for (const l of loads)
    if (!declared.has(l.index) && memberChain(src, l.end) !== 'other') return true;
  // Where the value at `at` holds node:fs (a require-like load of an fs module, or a binding), the index after it;
  // else -1.
  const fsValueEnd = (at: number): number => {
    const load = loads.find((l) => l.index === at);
    if (load) return load.end;
    const id = /[A-Za-z_$][\w$]*/y;
    id.lastIndex = at;
    const m = id.exec(src);
    return m && bindings.has(m[0]) ? id.lastIndex : -1;
  };
  // follow aliases and destructuring until no new binding appears
  for (let size = -1; size !== bindings.size; ) {
    size = bindings.size;
    for (const { target, at } of decls) {
      const end = fsValueEnd(at);
      if (end === -1) continue;
      const kind = memberChain(src, end);
      if (kind === 'write') return true;
      if (kind === 'other') continue;
      if (!target.startsWith('{')) bind(target);
      else if (scanPattern(target.slice(1, -1))) return true;
    }
  }
  for (const b of bindings)
    for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${esc(b)}(?![\\w$])`, 'g')))
      if (memberChain(src, m.index + m[0].length) === 'write') return true;
  return false;
}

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
    ];
    const no = [
      "import { readFile, lstat } from 'node:fs/promises';",
      "const fs = require('node:fs');\nfs.readFileSync(a);",
      "const { readFile } = require('fs/promises');",
      "export { readFile } from 'node:fs/promises';",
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
    // semicolon-free code: the import clause must not run across two imports
    expect(importsWriteApi("import { readFile } from 'node:fs/promises'\nimport { rm } from './local'")).toBe(false);
    expect(importsWriteApi("import { x } from './local'\nimport { readFile } from 'node:fs/promises'\nconst rm = 1")).toBe(false);
    expect(importsWriteApi("import { a } from './a'\nimport { rm } from 'node:fs/promises'")).toBe(true);
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((f) => `src/${f.split('\\').join('/')}`)
      .filter((f) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && statSync(f).isFile());
    expect(files.filter((f) => !WRITE_ALLOWLIST.includes(f) && importsWriteApi(readFileSync(f, 'utf8')))).toEqual([]);
    // the scan still sees the one real writer, which the allowlist exempts
    expect(importsWriteApi(readFileSync('src/core/safe-fs.ts', 'utf8'))).toBe(true);
    // native.ts reads and hashes only through safe-fs: no open, no write
    expect(importsWriteApi(readFileSync('src/core/native.ts', 'utf8'))).toBe(false);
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
