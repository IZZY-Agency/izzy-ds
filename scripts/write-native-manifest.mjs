// Writes native-dist/manifest.json, the native manifest the kit verifies its native files against (Plan 0's
// NativeManifest, read by src/core/native.ts and the trust snapshot): { "version": 1, "files": { "native-dist/<rel>":
// "sha256:<hex>" } }, keys sorted, one entry for every file under native-dist/ except the manifest itself. With no
// native file yet (0.1) it writes { "version": 1, "files": {} }.
//
//   node scripts/write-native-manifest.mjs          write the manifest
//   node scripts/write-native-manifest.mjs --check  exit 1, naming each mismatch, unless the manifest on disk is exact
//
// Plan 3 Task 20 creates it; the release workflow's publish job runs it after unpacking the native artifacts. Plans
// 5-6 modify it, never replace it. Plain ESM on Node's own modules. It works from any folder: the repository root is
// the folder above this script, and it writes only native-dist/ (the folder, then the manifest) in that root. A link
// anywhere under native-dist/, or native-dist/ itself as a link, is refused: the kit's reader refuses links too.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_DIR = 'native-dist';
const MANIFEST_REL = `${NATIVE_DIR}/manifest.json`;

function fail(lines) {
  for (const line of lines) process.stderr.write(`${line}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check'))
  fail([`usage: node scripts/write-native-manifest.mjs [--check] (got ${JSON.stringify(args)})`]);
const check = args[0] === '--check';

/** lstat, or undefined when nothing is there. */
function lstatOrNone(abs) {
  try {
    return lstatSync(abs);
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Every regular file under native-dist/ (the manifest aside) as a sorted repo-relative POSIX path, and every refusal. */
function walk() {
  const files = [];
  const refused = [];
  const top = lstatOrNone(path.join(ROOT, NATIVE_DIR));
  if (top === undefined) return { files, refused, exists: false };
  if (!top.isDirectory()) return { files, refused: [`${NATIVE_DIR} is not a real folder (a link or a file)`], exists: true };
  const visit = (rel) => {
    for (const name of readdirSync(path.join(ROOT, ...rel.split('/'))).sort()) {
      const childRel = `${rel}/${name}`;
      const st = lstatSync(path.join(ROOT, ...childRel.split('/')));
      if (st.isSymbolicLink()) refused.push(`${childRel} is a link`);
      else if (st.isDirectory()) visit(childRel);
      else if (!st.isFile()) refused.push(`${childRel} is not a regular file`);
      else if (childRel !== MANIFEST_REL) files.push(childRel);
    }
  };
  visit(NATIVE_DIR);
  files.sort();
  return { files, refused, exists: true };
}

const { files, refused, exists } = walk();
if (refused.length > 0) fail(refused.map((r) => `write-native-manifest: ${r}`));

const expected = {};
for (const rel of files) expected[rel] = `sha256:${createHash('sha256').update(readFileSync(path.join(ROOT, ...rel.split('/')))).digest('hex')}`;
const text = `${JSON.stringify({ version: 1, files: expected }, null, 2)}\n`;
const manifestAbs = path.join(ROOT, ...MANIFEST_REL.split('/'));

if (check) {
  const st = lstatOrNone(manifestAbs);
  if (st === undefined) fail([`write-native-manifest --check: ${MANIFEST_REL} is missing`]);
  if (!st.isFile()) fail([`write-native-manifest --check: ${MANIFEST_REL} is not a regular file`]);
  let onDisk;
  try {
    onDisk = JSON.parse(readFileSync(manifestAbs, 'utf8'));
  } catch {
    fail([`write-native-manifest --check: ${MANIFEST_REL} is not valid JSON`]);
  }
  const problems = [];
  if (onDisk?.version !== 1) problems.push(`${MANIFEST_REL}: version is ${JSON.stringify(onDisk?.version)}, not 1`);
  const listed = onDisk !== null && typeof onDisk?.files === 'object' && !Array.isArray(onDisk.files) ? onDisk.files : {};
  if (listed !== onDisk?.files) problems.push(`${MANIFEST_REL}: "files" is not an object`);
  for (const rel of Object.keys(expected)) {
    if (!Object.hasOwn(listed, rel)) problems.push(`${rel}: on disk but not in ${MANIFEST_REL}`);
    else if (listed[rel] !== expected[rel]) problems.push(`${rel}: its digest is ${expected[rel]}, ${MANIFEST_REL} says ${listed[rel]}`);
  }
  for (const rel of Object.keys(listed).sort()) if (!Object.hasOwn(expected, rel)) problems.push(`${rel}: in ${MANIFEST_REL} but not on disk`);
  if (problems.length === 0 && readFileSync(manifestAbs, 'utf8') !== text) problems.push(`${MANIFEST_REL}: not in the form this script writes (key order or layout)`);
  if (problems.length > 0) fail(problems.map((p) => `write-native-manifest --check: ${p}`));
  process.stdout.write(`${MANIFEST_REL} matches the ${files.length} native file(s)\n`);
} else {
  if (!exists) mkdirSync(path.join(ROOT, NATIVE_DIR));
  const existing = lstatOrNone(manifestAbs);
  if (existing !== undefined && !existing.isFile()) fail([`write-native-manifest: ${MANIFEST_REL} is not a regular file`]);
  // a temp file beside it, then a rename: a reader never sees half a manifest
  const temp = `${manifestAbs}.${process.pid}.tmp`;
  writeFileSync(temp, text, { flag: 'wx' });
  renameSync(temp, manifestAbs);
  process.stdout.write(`wrote ${MANIFEST_REL} (${files.length} native file(s))\n`);
}
