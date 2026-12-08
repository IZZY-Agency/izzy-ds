// Checks a release tag against the versions the repository states (Plan 3 Task 20, spec §12):
//
//   node scripts/check-release-version.mjs <tag>
//
// Plain releases only: a tag is `v<major>.<minor>.<patch>` with no leading zeros, and package.json's "version" is the
// same three numbers; a prerelease (`-rc.1`) or build metadata (`+build.5`) is refused with a message saying so.
// Exits 1, naming each mismatch, unless <tag> is exactly `v<version>` and the same version is stated in all four places
// that carry it: package.json "version", compat.json "izzyDs", plugins/izzy-ds/.claude-plugin/plugin.json "version", and
// README.md's `## Install` section, which must hold the complete npm command (`npx --prefix=/ izzy-ds@<version> init`)
// and the complete marketplace command (`claude plugin marketplace add IZZY-Agency/izzy-ds@v<version>`); each version or
// ref token there is compared whole, so `0.1.0+build` is not `0.1.0`. The skill route (`npx skills add …`) tracks the
// repository on purpose and is not checked. The release workflow's verify job runs this on the pushed tag. Plain ESM on
// Node's own modules; it works from any folder (the repository root is the folder above this script) and only reads.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'plugins/izzy-ds/.claude-plugin/plugin.json';
const PLAIN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const POLICY = 'plain releases only (v<major>.<minor>.<patch>, no leading zeros): a prerelease or build metadata is not released';

function fail(lines) {
  for (const line of lines) process.stderr.write(`check-release-version: ${line}\n`);
  process.exit(1);
}

const read = (rel) => readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
function field(rel, key) {
  let json;
  try {
    json = JSON.parse(read(rel));
  } catch (e) {
    fail([`${rel} cannot be read as JSON: ${e.message}`]);
  }
  return json !== null && typeof json === 'object' && typeof json[key] === 'string' ? json[key] : undefined;
}

/** Why `v` is not a plain release version, or undefined when it is one. */
function notPlain(v) {
  if (PLAIN.test(v)) return undefined;
  if (/^\d+\.\d+\.\d+[-+]/.test(v)) return POLICY;
  return 'not a version of the form <major>.<minor>.<patch> with no leading zeros';
}

const args = process.argv.slice(2);
if (args.length !== 1) fail([`usage: node scripts/check-release-version.mjs <tag> (got ${args.length} arguments)`]);
const tag = args[0];

const version = field('package.json', 'version');
if (version === undefined) fail(['package.json has no "version"']);
const versionProblem = notPlain(version);
if (versionProblem !== undefined) fail([`package.json's version ${JSON.stringify(version)}: ${versionProblem}`]);

const problems = [];
const tagProblem = tag.startsWith('v') ? notPlain(tag.slice(1)) : 'a release tag starts with v';
if (tagProblem !== undefined) problems.push(`the tag ${JSON.stringify(tag)}: ${tagProblem}`);
else if (tag !== `v${version}`) problems.push(`the tag ${JSON.stringify(tag)} is not v${version}, package.json's version`);

for (const [rel, key] of [
  ['compat.json', 'izzyDs'],
  [PLUGIN, 'version'],
]) {
  const got = field(rel, key);
  if (got === undefined) problems.push(`${rel} has no "${key}" (package.json says ${version})`);
  else if (got !== version) problems.push(`${rel} says ${key} ${got}, package.json says ${version}`);
}

// README.md's `## Install` section only: from its heading to the next level-2 heading.
const readme = read('README.md').replace(/\r\n/g, '\n');
const install = /(?:^|\n)## Install\n([\s\S]*?)(?=\n## |$)/.exec(readme)?.[1];
if (install === undefined) problems.push('README.md has no "## Install" section');
else {
  const TOKEN = '([^\\s`\'"<>]+)';
  const commands = [
    { name: 'npm', re: new RegExp(`npx --prefix=/ izzy-ds@${TOKEN} init(?=[\\s\`]|$)`, 'g'), want: version, shape: `npx --prefix=/ izzy-ds@${version} init` },
    {
      name: 'marketplace',
      re: new RegExp(`claude plugin marketplace add IZZY-Agency/izzy-ds@${TOKEN}`, 'g'),
      want: `v${version}`,
      shape: `claude plugin marketplace add IZZY-Agency/izzy-ds@v${version}`,
    },
  ];
  for (const c of commands) {
    const found = [...install.matchAll(c.re)].map((m) => m[1]);
    if (found.length === 0) problems.push(`README.md's Install section has no complete ${c.name} command \`${c.shape}\``);
    for (const got of found) if (got !== c.want) problems.push(`README.md's Install section: the ${c.name} command pins ${got}, not ${c.want}`);
  }
  // Every other pinned izzy-ds version or ref there, compared whole (`izzy-ds@izzy-ds` is the plugin@marketplace name).
  for (const m of install.matchAll(/izzy-ds@(v?\d[^\s`'"<>]*)/g))
    if (m[1] !== version && m[1] !== `v${version}`) problems.push(`README.md's Install section pins izzy-ds@${m[1]}, package.json says ${version}`);
}

if (problems.length > 0) fail([...new Set(problems)]);
process.stdout.write(`${tag} matches package.json, compat.json, ${PLUGIN} and README.md's Install section\n`);
