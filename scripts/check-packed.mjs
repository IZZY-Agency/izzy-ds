// Checks what `npm pack --json` packed, for the release workflow's pack job (review 1 of PR #80):
//
//   node scripts/check-packed.mjs <npm pack --json output file>
//
// Exits 1, naming each problem, unless the output describes exactly one tarball of this package at package.json's
// version, holding what a release must hold (the `bin` target, every `exports` target, and at least one file under
// each `files` entry; native-dist/ holds exactly manifest.json and the files that manifest lists), and nothing outside
// package.json's `files` but what npm always packs (package.json, README and LICENSE files at the package root), from
// a package.json with no `publishConfig` (it could send `npm publish` to another registry or tag; review 2). The
// digests themselves are checked after install, by the kit's own reader (test/repo/installed-package.test.ts). Plain ESM
// on Node's own modules; it works from any folder (the repository root is the folder above this script) and only reads.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_DIR = 'native-dist';
const MANIFEST = `${NATIVE_DIR}/manifest.json`;
const ALWAYS = /^(?:package\.json|(?:README|LICEN[CS]E)(?:\.[^/]*)?)$/i;

function fail(lines) {
  for (const line of lines) process.stderr.write(`check-packed: ${line}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 1) fail([`usage: node scripts/check-packed.mjs <npm pack --json output> (got ${args.length} arguments)`]);
const json = (file, what) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return fail([`${what} cannot be read as JSON: ${e.message}`]);
  }
};
const pkg = json(path.join(ROOT, 'package.json'), 'package.json');
const packed = json(path.resolve(args[0]), args[0]);
if (!Array.isArray(packed) || packed.length !== 1) fail([`expected npm pack --json output for one tarball, got ${Array.isArray(packed) ? packed.length : typeof packed}`]);
const [tarball] = packed;
const problems = [];
if (tarball?.name !== pkg.name || tarball?.version !== pkg.version)
  problems.push(`the tarball is ${tarball?.name}@${tarball?.version}, package.json is ${pkg.name}@${pkg.version}`);
const files = Array.isArray(tarball?.files) ? tarball.files.map((f) => f?.path) : [];
if (files.length === 0) problems.push('the tarball lists no files');
const allowed = Array.isArray(pkg.files) ? pkg.files : [];
for (const entry of allowed) if (typeof entry !== 'string' || /[*?[\]{}!]/.test(entry)) problems.push(`package.json files entry ${JSON.stringify(entry)} is not a plain path`);
const inFiles = (p) => ALWAYS.test(p) || allowed.some((entry) => p === entry || p.startsWith(`${entry.replace(/\/+$/, '')}/`));
for (const p of files) if (typeof p !== 'string' || !inFiles(p)) problems.push(`${JSON.stringify(p)} is packed but outside package.json's files`);
const listed = new Set(files);
if (pkg.publishConfig !== undefined) problems.push('package.json has a publishConfig, which could change where or under which tag npm publishes');
const targets = [];
const collect = (v) => (typeof v === 'string' ? targets.push(v) : v !== null && typeof v === 'object' ? Object.values(v).forEach(collect) : undefined);
collect(typeof pkg.bin === 'string' ? [pkg.bin] : pkg.bin);
collect(pkg.exports);
for (const target of [...new Set(targets.map((t) => t.replace(/^\.\//, '')))].sort())
  if (!listed.has(target)) problems.push(`${target}, a bin or exports target of package.json, is not in the tarball`);
for (const entry of allowed) {
  if (typeof entry !== 'string' || entry === NATIVE_DIR) continue;
  const dir = entry.replace(/\/+$/, '');
  if (!files.some((p) => p === dir || (typeof p === 'string' && p.startsWith(`${dir}/`)))) problems.push(`nothing under ${dir}, which package.json's files names, is in the tarball`);
}
if (!listed.has(MANIFEST)) problems.push(`${MANIFEST} is not in the tarball`);
else {
  const manifest = json(path.join(ROOT, ...MANIFEST.split('/')), MANIFEST);
  const natives = manifest !== null && typeof manifest?.files === 'object' && !Array.isArray(manifest.files) ? Object.keys(manifest.files) : null;
  if (natives === null) problems.push(`${MANIFEST} has no "files" object`);
  else {
    for (const rel of natives.sort()) if (!listed.has(rel)) problems.push(`${rel} is listed in ${MANIFEST} but not in the tarball`);
    const known = new Set(natives);
    for (const p of files)
      if (typeof p === 'string' && p.startsWith(`${NATIVE_DIR}/`) && p !== MANIFEST && !known.has(p)) problems.push(`${p} is packed under ${NATIVE_DIR}/ but ${MANIFEST} does not list it`);
  }
}
if (problems.length > 0) fail(problems);
process.stdout.write(`${tarball.filename}: ${files.length} file(s), the native manifest and its files, nothing outside package.json's files\n`);
