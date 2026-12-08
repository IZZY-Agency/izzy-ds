#!/usr/bin/env node
// Builds what the npm package ships for Android into native-dist/android/ (Plan 6 Tasks 15 and 16):
//   izzy-ds-detekt-rules-v1.jar   the kit's detekt 1.23.8 rules (Gradle :detekt-v1:jar)
//   izzy-ds-detekt-rules-v2.jar   the kit's detekt 2.0.0-alpha.6 rules (Gradle :detekt-v2:jar)
//   external-tools.json           native/android/external-tools.json, the pinned tool list
//   kit/                          the files git tracks under native/android/kit that kit-files.json matches
// and then records every native file's digest in native-dist/manifest.json.
//
//   node scripts/build-native-android.mjs                 build and write the manifest (npm run build:native:android)
//   node scripts/build-native-android.mjs --no-manifest   leave the manifest alone (CI's native job; the release's
//                                                         pack job writes it)
//
// A --no-manifest run writes under native-dist/android/ only, plus Gradle's own build state under native/android/
// (build/, .gradle/, .kotlin/: git ignores them). A run without the flag also writes native-dist/manifest.json. A run
// that fails, at any step, leaves no native-dist/android/ and exits with the failing step's status.
//
// It DELETES native-dist/android first, so that a failed build can never leave an old JAR that looks current. Before
// that it proves where it is: the repository root is the folder above this script, that folder is the top of a git
// work tree that tracks this script, and no symbolic link sits at native-dist, native-dist/android or any folder the
// build reads or writes. What ships besides the JARs is copied only from git's list of tracked files (a tracked link
// is refused), so nothing untracked or ignored can. Gradle runs with --no-daemon and with JAVA_HOME, which must name a
// JDK 21 (compat.json `java`); nothing else in the environment picks the JDK. macOS and Linux only.
// Plain ESM on Node's own modules.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'build-native-android';
const SCRIPT_REL = 'scripts/build-native-android.mjs';
const OUT_REL = 'native-dist/android';
const ANDROID = 'native/android';
const KIT = `${ANDROID}/kit`;
const TOOLS = `${ANDROID}/external-tools.json`;
const ENGINES = ['v1', 'v2'];
const jarName = (engine) => `izzy-ds-detekt-rules-${engine}.jar`;
const jarRel = (engine) => `${ANDROID}/detekt-${engine}/build/libs/${jarName(engine)}`;

class Stop extends Error {
  constructor(message, status = 1) {
    super(message);
    this.status = status;
  }
}

const say = (line) => process.stderr.write(`${NAME}: ${line}\n`);
const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// a git hook's variables (GIT_DIR, GIT_WORK_TREE, …) would point git at another repository; the list is git's own
function gitEnv() {
  const env = { ...process.env };
  const r = spawnSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', env });
  if (r.error !== undefined || r.status !== 0) throw new Stop('git is not on PATH, or cannot list its own environment variables; nothing was changed');
  for (const name of r.stdout.split('\n')) if (name !== '') delete env[name];
  return env;
}

function git(root, env, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.error === undefined && r.status === 0, out: r.stdout ?? '' };
}

/**
 * kit-files.json's globs, as the kit's own reader accepts them (src/adapters/android/kit-catalog.ts kitFiles): a
 * non-empty array of kit-relative POSIX globs. This script matches them with literal segments, `*` inside a segment
 * and a whole-segment `**`; any other glob syntax is refused rather than read differently.
 */
function kitGlobs(root) {
  const file = path.join(root, KIT, 'kit-files.json');
  let globs;
  try {
    globs = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Stop(`cannot read ${KIT}/kit-files.json (${err.message}); the kit can't ship without it, nothing was changed`);
  }
  if (!Array.isArray(globs) || globs.length === 0 || !globs.every((g) => typeof g === 'string')) {
    throw new Stop(`${KIT}/kit-files.json must be a non-empty array of glob strings; nothing was changed`);
  }
  for (const g of globs) {
    const parts = g.split('/');
    if (g.startsWith('/') || parts.some((s) => s === '' || s === '.' || s === '..') || /[?[\]{}!\\]/.test(g) || parts.some((s) => s.includes('**') && s !== '**')) {
      throw new Stop(`${KIT}/kit-files.json holds ${JSON.stringify(g)}, which is not a glob this script reads; nothing was changed`);
    }
  }
  return globs;
}

function segmentMatches(pattern, segment) {
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
  return re.test(segment);
}

function globMatches(glob, rel) {
  const g = glob.split('/');
  const r = rel.split('/');
  const walk = (i, j) => {
    if (i === g.length) return j === r.length;
    if (g[i] === '**') {
      for (let k = j; k <= r.length; k++) if (walk(i + 1, k)) return true;
      return false;
    }
    return j < r.length && segmentMatches(g[i], r[j]) && walk(i + 1, j + 1);
  };
  return walk(0, 0);
}

/** Every tracked regular file to copy, as [repo path, path under OUT]; refuses a tracked link or submodule. */
function payload(root, env, globs) {
  const listed = git(root, env, ['ls-files', '-s', '-z', '--', TOOLS, KIT]);
  if (!listed.ok) throw new Stop(`git cannot list the tracked files of ${KIT}; nothing was changed`);
  const copies = [];
  const matched = new Set();
  let tools = false;
  for (const entry of listed.out.split('\0')) {
    if (entry === '') continue;
    const mode = entry.slice(0, entry.indexOf(' '));
    const file = entry.slice(entry.indexOf('\t') + 1);
    if (file === TOOLS) tools = true;
    else if (!file.startsWith(`${KIT}/`)) throw new Stop(`git listed ${file}, which is neither ${TOOLS} nor under ${KIT}/`);
    const rel = file === TOOLS ? undefined : file.slice(KIT.length + 1);
    const hits = rel === undefined ? [] : globs.filter((g) => globMatches(g, rel));
    if (rel !== undefined && hits.length === 0) continue;
    if (mode === '120000') throw new Stop(`${file} is a symbolic link in git; the payload holds regular files only`);
    if (mode !== '100644' && mode !== '100755') throw new Stop(`${file} has the git mode ${mode}; the payload holds regular files only`);
    for (const g of hits) matched.add(g);
    copies.push([file, rel === undefined ? 'external-tools.json' : `kit/${rel}`]);
  }
  if (!tools) throw new Stop(`git does not track ${TOOLS}`);
  const unmatched = globs.filter((g) => !matched.has(g));
  if (unmatched.length > 0) throw new Stop(`${KIT}/kit-files.json glob ${unmatched.join(', ')} matches no tracked file`);
  return copies;
}

/** A tracked file, reached through real folders only, that is a regular file on disk. */
function checkSource(root, file) {
  const parts = file.split('/');
  for (let i = 1; i < parts.length; i++) {
    const walked = parts.slice(0, i).join('/');
    if (isLink(path.join(root, walked))) throw new Stop(`${walked} is a symbolic link; the payload is copied through real folders only`);
  }
  let st;
  try {
    st = lstatSync(path.join(root, file));
  } catch {
    throw new Stop(`${file} is tracked but not on disk`);
  }
  if (!st.isFile()) throw new Stop(`${file} is not a regular file`);
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error !== undefined) throw new Stop(`${path.basename(cmd)} could not start: ${r.error.message}`);
  if (r.status !== 0) throw new Stop(`${path.basename(cmd)} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`, r.status ?? 1);
}

/** Everything checked while nothing is deleted yet; returns what the build needs. */
function preflight(argv) {
  let manifest = true;
  if (argv.length === 1 && argv[0] === '--no-manifest') manifest = false;
  else if (argv.length !== 0) {
    throw new Stop(`usage: node ${SCRIPT_REL} [--no-manifest]\n  writes ${OUT_REL}/ (deleted first), Gradle build state under ${ANDROID}/, and, without --no-manifest, native-dist/manifest.json`, 2);
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Stop(`building the Android rules JARs needs macOS or Linux; nothing was changed`);
  const invoked = process.argv[1] === undefined ? undefined : path.resolve(process.argv[1]);
  if (invoked !== undefined && isLink(invoked)) throw new Stop(`${invoked} is a symbolic link; run the script from its own place in the repository`);
  const self = fileURLToPath(import.meta.url);
  const root = path.dirname(path.dirname(self));
  if (root === path.parse(root).root) throw new Stop(`cannot tell which repository this script is in (got ${root})`);
  if (isLink(path.join(root, 'scripts')) || !lstatSync(path.join(root, 'scripts')).isDirectory()) throw new Stop(`${root}/scripts is not a real folder`);
  if (realpathSync(path.join(root, SCRIPT_REL)) !== realpathSync(self)) throw new Stop(`${self} is not ${root}/${SCRIPT_REL}`);
  const env = gitEnv();
  const top = git(root, env, ['rev-parse', '--show-toplevel']);
  if (!top.ok || realpathSync(top.out.trim()) !== realpathSync(root)) throw new Stop(`${root} is not the top of a git checkout`);
  if (!git(root, env, ['ls-files', '--error-unmatch', '--', SCRIPT_REL]).ok) throw new Stop(`git does not track ${SCRIPT_REL} in ${root}`);
  // Every path the run deletes, builds in, copies from or runs: a link left at one would lead it somewhere else.
  const used = ['native-dist', OUT_REL, 'native', ANDROID, `${ANDROID}/gradlew`, KIT, 'scripts/write-native-manifest.mjs'];
  for (const e of ENGINES) used.push(`${ANDROID}/detekt-${e}`, `${ANDROID}/detekt-${e}/build`, `${ANDROID}/detekt-${e}/build/libs`, jarRel(e));
  for (const u of used) if (isLink(path.join(root, u))) throw new Stop(`${u} is a symbolic link; remove it, the build follows no link there`);
  if (!existsSync(path.join(root, ANDROID, 'gradlew')) || !existsSync(path.join(root, 'scripts/write-native-manifest.mjs'))) throw new Stop(`${root} is not the izzy-ds repository`);
  const javaHome = process.env.JAVA_HOME;
  if (javaHome === undefined || javaHome === '' || !path.isAbsolute(javaHome) || !existsSync(path.join(javaHome, 'bin', 'java'))) {
    throw new Stop('JAVA_HOME must name a JDK 21 (an absolute folder holding bin/java); Gradle is given nothing else; nothing was changed');
  }
  const copies = payload(root, env, kitGlobs(root));
  for (const [file] of copies) checkSource(root, file);
  return { root, env, manifest, javaHome, copies };
}

function build({ root, env, manifest, javaHome, copies }) {
  const out = path.join(root, OUT_REL);
  // A JAR an earlier build left would be copied if Gradle's jar task failed to replace it: gone before Gradle runs.
  for (const e of ENGINES) rmSync(path.join(root, jarRel(e)), { force: true });
  run(path.join(root, ANDROID, 'gradlew'), ['-p', ANDROID, ...ENGINES.map((e) => `:detekt-${e}:jar`), '--no-daemon'], { cwd: root, env: { ...env, JAVA_HOME: javaHome } });
  mkdirSync(path.join(root, 'native-dist'), { recursive: true });
  mkdirSync(out); // new: the run deleted it, and nothing else may have made it since
  for (const e of ENGINES) {
    const jar = path.join(root, jarRel(e));
    if (isLink(jar) || !existsSync(jar) || !lstatSync(jar).isFile()) throw new Stop(`Gradle reported success but wrote no ${jarRel(e)}`);
    copyFileSync(jar, path.join(out, jarName(e)));
  }
  for (const [file, target] of copies) {
    checkSource(root, file);
    mkdirSync(path.dirname(path.join(out, target)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(out, target));
  }
  if (manifest) run(process.execPath, [path.join(root, 'scripts/write-native-manifest.mjs')], { cwd: root, env });
}

function main() {
  let ready;
  try {
    ready = preflight(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    say(err.message);
    return err.status;
  }
  const out = path.join(ready.root, OUT_REL);
  rmSync(out, { recursive: true, force: true });
  try {
    build(ready);
    return 0;
  } catch (err) {
    say(err instanceof Stop ? err.message : `failed: ${err instanceof Error ? err.message : String(err)}`);
    // From the delete on, a run that fails leaves no native-dist/android: never half a payload.
    if (!isLink(path.join(ready.root, 'native-dist')) && !isLink(out)) {
      try {
        rmSync(out, { recursive: true, force: true });
      } catch (e) {
        say(`could not remove ${OUT_REL}; what it holds is unfinished (${e.message})`);
      }
    }
    return err instanceof Stop ? err.status : 1;
  }
}

process.exitCode = main();
