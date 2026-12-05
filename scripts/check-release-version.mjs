// Checks a release tag against the versions the repository states (Plan 3 Task 20, spec §12):
//
//   node scripts/check-release-version.mjs <tag>
//
// Exits 1, naming each mismatch, unless <tag> is exactly `v<version>`, where <version> is package.json's "version",
// and the same version is plugins/izzy-ds/.claude-plugin/plugin.json's "version" and the one in README.md's
// `npx --prefix=/ izzy-ds@<version> init` line; every other pinned izzy-ds version in README.md (`izzy-ds@<x.y.z>`,
// `izzy-ds@v<x.y.z>`) must be the same one too. The release workflow's verify job runs it on the pushed tag.
// Plain ESM on Node's own modules; it works from any folder (the repository root is the folder above this script)
// and only reads.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'plugins/izzy-ds/.claude-plugin/plugin.json';

function fail(lines) {
  for (const line of lines) process.stderr.write(`check-release-version: ${line}\n`);
  process.exit(1);
}

const read = (rel) => readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
function versionIn(rel) {
  let json;
  try {
    json = JSON.parse(read(rel));
  } catch (e) {
    fail([`${rel} cannot be read as JSON: ${e.message}`]);
  }
  return typeof json?.version === 'string' ? json.version : undefined;
}

const args = process.argv.slice(2);
if (args.length !== 1) fail([`usage: node scripts/check-release-version.mjs <tag> (got ${args.length} arguments)`]);
const tag = args[0];

const version = versionIn('package.json');
if (version === undefined || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) fail([`package.json has no valid "version" (${JSON.stringify(version)})`]);

const problems = [];
if (tag !== `v${version}`) problems.push(`the tag ${JSON.stringify(tag)} is not v${version}, package.json's version`);

const pluginVersion = versionIn(PLUGIN);
if (pluginVersion === undefined) problems.push(`${PLUGIN} has no "version" (package.json says ${version})`);
else if (pluginVersion !== version) problems.push(`${PLUGIN} says version ${pluginVersion}, package.json says ${version}`);

const readme = read('README.md');
if (!readme.includes(`npx --prefix=/ izzy-ds@${version} init`)) problems.push(`README.md has no \`npx --prefix=/ izzy-ds@${version} init\` line`);
const pinned = new Set([...readme.matchAll(/\bizzy-ds@v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]*[0-9A-Za-z])?)/g)].map((m) => m[1]));
for (const other of [...pinned].filter((v) => v !== version).sort()) problems.push(`README.md pins izzy-ds ${other}, package.json says ${version}`);

if (problems.length > 0) fail(problems);
process.stdout.write(`${tag} matches package.json, ${PLUGIN} and README.md\n`);
