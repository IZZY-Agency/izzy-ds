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
//   node scripts/build-native-android.mjs --check         build nothing: fail unless native-dist/android/ holds exactly
//                                                         the files a build writes (the release's pack job, on what it
//                                                         unpacked): both JARs, not empty, and each copied file as it
//                                                         is in this checkout. It needs no JDK and writes nothing
//
// A --no-manifest run writes under native-dist/android/ only, plus Gradle's own build state under native/android/
// (build/, .gradle/, .kotlin/: git ignores them). A run without the flag also writes native-dist/manifest.json. A run
// that fails, at any step, leaves no native-dist/android/ and exits with the failing step's status.
//
// It DELETES native-dist/android first, so that a failed build can never leave an old JAR that looks current. Before
// that it proves where it is: the repository root is the folder above the `scripts` folder the script was invoked
// through (a real folder, never a link into another checkout), the running file is that root's script, that folder is
// the top of a git work tree that tracks this script, and no symbolic link sits at native-dist, native-dist/android,
// Gradle's state paths or any folder the build reads or writes. What ships besides the JARs is copied only from git's
// list of tracked files (a tracked link is refused), selected by kit-files.json with the kit reader's own rule
// (kitFiles in src/adapters/android/kit-catalog.ts), so nothing untracked or ignored can. Gradle runs with --no-daemon
// and with JAVA_HOME, whose bin/java must be an executable file of the Java major version compat.json `tools.java`
// names; nothing else in the environment picks the JDK. macOS and Linux only.
// Plain ESM on Node's own modules.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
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
const CATALOG = `${KIT}/kit-files.json`;
// What the kit's reader leaves out whatever the globs say (kitFiles: expandRepoGlobs with KIT_BUILD_OUTPUT).
const KIT_PRUNED = ['build', '.gradle', '.kotlin'];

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
 * non-empty array of kit-relative POSIX globs (isRepoPath). The catalog is read only once git tracks it as a regular
 * file and it is one on disk, reached through real folders (E09 of PR #123).
 */
function kitGlobs(root, env) {
  const tracked = git(root, env, ['ls-files', '-s', '-z', '--', CATALOG]);
  const mode = tracked.ok ? tracked.out.slice(0, tracked.out.indexOf(' ')) : '';
  if (!tracked.ok || tracked.out === '') throw new Stop(`git does not track ${CATALOG}; the kit can't ship without it, nothing was changed`);
  if (mode !== '100644' && mode !== '100755') throw new Stop(`${CATALOG} has the git mode ${mode}; it must be a regular file, nothing was changed`);
  checkSource(root, CATALOG);
  let globs;
  try {
    globs = JSON.parse(readFileSync(path.join(root, CATALOG), 'utf8'));
  } catch (err) {
    throw new Stop(`cannot read ${CATALOG} (${err.message}); the kit can't ship without it, nothing was changed`);
  }
  if (!Array.isArray(globs) || globs.length === 0 || !globs.every((g) => typeof g === 'string')) {
    throw new Stop(`${CATALOG} must be a non-empty array of glob strings; nothing was changed`);
  }
  for (const g of globs) {
    if (!isRepoPath(g)) throw new Stop(`${CATALOG} holds ${JSON.stringify(g)}, which is not a kit-relative POSIX glob; nothing was changed`);
  }
  return globs;
}

// src/core/safe-fs.ts isRepoPath, which the kit's reader applies to each glob and each file
function isRepoPath(p) {
  if (typeof p !== 'string' || p === '') return false;
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p)) return false;
  if (/^[A-Za-z]:/.test(p)) return false;
  if (p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/**
 * Whether the kit's reader lists the kit-relative file `rel` for `glob`: expandRepoGlobs's rule over kitDir with the
 * KIT_BUILD_OUTPUT excludes (pruned folders at the kit's root, `node_modules` at any depth, the root's `.git`), then
 * `path.posix.matchesGlob` (so `**` takes no dot entry). test/scripts/build-native-android.test.ts proves the two agree.
 */
function kitSelects(glob, rel) {
  const parts = rel.split('/');
  if (!isRepoPath(rel) || KIT_PRUNED.includes(parts[0]) || parts[0] === '.git' || parts.slice(0, -1).includes('node_modules')) return false;
  return path.posix.matchesGlob(rel, glob);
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
    const hits = rel === undefined ? [] : globs.filter((g) => kitSelects(g, rel));
    if (rel !== undefined && hits.length === 0) continue;
    if (mode === '120000') throw new Stop(`${file} is a symbolic link in git; the payload holds regular files only`);
    if (mode !== '100644' && mode !== '100755') throw new Stop(`${file} has the git mode ${mode}; the payload holds regular files only`);
    for (const g of hits) matched.add(g);
    copies.push([file, rel === undefined ? 'external-tools.json' : `kit/${rel}`]);
  }
  if (!tools) throw new Stop(`git does not track ${TOOLS}`);
  if (!copies.some(([file]) => file === CATALOG)) throw new Stop(`${CATALOG} must match itself: the kit's reader needs it in what ships`);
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

/**
 * JAVA_HOME, once its bin/java is an executable regular file that reports the Java major version the build needs:
 * compat.json `tools.java`, the JDK the kit's Gradle builds are pinned to (E12 of PR #123).
 */
function checkJava(root, env) {
  let need;
  try {
    need = JSON.parse(readFileSync(path.join(root, 'compat.json'), 'utf8')).tools.java;
  } catch (err) {
    throw new Stop(`cannot read the Java version the build needs from compat.json (${err.message}); nothing was changed`);
  }
  if (typeof need !== 'string' || !/^[0-9]+$/.test(need)) throw new Stop(`compat.json tools.java is ${JSON.stringify(need)}, not a Java major version; nothing was changed`);
  const refuse = (why) => new Stop(`JAVA_HOME must name a JDK ${need} (${why}); Gradle is given nothing else; nothing was changed`);
  const javaHome = process.env.JAVA_HOME;
  if (javaHome === undefined || javaHome === '' || !path.isAbsolute(javaHome)) throw refuse('an absolute folder holding bin/java');
  const java = path.join(javaHome, 'bin', 'java');
  let st;
  try {
    st = lstatSync(java);
    if (st.isSymbolicLink()) st = lstatSync(realpathSync(java)); // a JDK's own links (Homebrew's) lead to its launcher
  } catch {
    throw refuse(`${java} does not exist`);
  }
  if (!st.isFile()) throw refuse(`${java} is not a regular file`);
  try {
    accessSync(java, constants.X_OK);
  } catch {
    throw refuse(`${java} is not executable`);
  }
  // SIGKILL at the deadline: a launcher that ignores SIGTERM would otherwise hold the probe forever (G09 of PR #123).
  // IZZY_DS_BUILD_JAVA_PROBE_MS shortens the deadline for the script's own tests.
  const ms = /^[1-9][0-9]{0,5}$/.test(process.env.IZZY_DS_BUILD_JAVA_PROBE_MS ?? '') ? Number(process.env.IZZY_DS_BUILD_JAVA_PROBE_MS) : 60_000;
  const r = spawnSync(java, ['-XshowSettings:properties', '-version'], { encoding: 'utf8', env: { ...env, JAVA_HOME: javaHome }, timeout: ms, killSignal: 'SIGKILL' });
  const spec = /^\s*java\.specification\.version = (\S+)\s*$/m.exec(r.stderr ?? '')?.[1];
  if (r.error !== undefined || r.status !== 0 || spec === undefined) throw refuse(`${java} -XshowSettings:properties -version did not report its version`);
  if (spec !== need) throw refuse(`${java} is Java ${spec}`);
  return javaHome;
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error !== undefined) throw new Stop(`${path.basename(cmd)} could not start: ${r.error.message}`);
  if (r.status !== 0) throw new Stop(`${path.basename(cmd)} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`, r.status ?? 1);
}

/** Everything checked while nothing is deleted yet; returns what the build needs. */
function preflight(argv) {
  let manifest = true;
  let checkOnly = false;
  if (argv.length === 1 && argv[0] === '--no-manifest') manifest = false;
  else if (argv.length === 1 && argv[0] === '--check') checkOnly = true;
  else if (argv.length !== 0) {
    throw new Stop(`usage: node ${SCRIPT_REL} [--no-manifest | --check]\n  writes ${OUT_REL}/ (deleted first), Gradle build state under ${ANDROID}/, and, without --no-manifest, native-dist/manifest.json; --check writes nothing`, 2);
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Stop(`building the Android rules JARs needs macOS or Linux; nothing was changed`);
  // The root comes from the path the script was invoked by, as written: its `scripts` folder is checked before anything
  // follows it, since the module's own URL is already resolved through any link (E07 of PR #123).
  if (process.argv[1] === undefined) throw new Stop(`cannot tell how this script was invoked; run node ${SCRIPT_REL}`);
  const invoked = path.resolve(process.argv[1]);
  if (isLink(invoked)) throw new Stop(`${invoked} is a symbolic link; run the script from its own place in the repository`);
  const scripts = path.dirname(invoked);
  if (isLink(scripts)) throw new Stop(`${scripts} is a symbolic link; run the script from its own place in the repository`);
  let root = path.dirname(scripts);
  if (root === path.parse(root).root || path.basename(scripts) !== 'scripts') throw new Stop(`cannot tell which repository this script is in (got ${invoked})`);
  if (!lstatSync(scripts).isDirectory()) throw new Stop(`${scripts} is not a real folder`);
  const self = fileURLToPath(import.meta.url);
  if (realpathSync(path.join(root, SCRIPT_REL)) !== realpathSync(self)) throw new Stop(`${self} is not ${root}/${SCRIPT_REL}`);
  const env = gitEnv();
  const top = git(root, env, ['rev-parse', '--show-toplevel']);
  // only git's own final newline goes: a folder name may end in a space (E11 of PR #123)
  const topPath = top.out.endsWith('\n') ? top.out.slice(0, -1) : top.out;
  if (!top.ok || realpathSync(topPath) !== realpathSync(root)) throw new Stop(`${root} is not the top of a git checkout`);
  // From here on only the canonical checkout it proved: every later read, deletion and Gradle call (G08 of PR #123).
  root = realpathSync(root);
  if (!git(root, env, ['ls-files', '--error-unmatch', '--', SCRIPT_REL]).ok) throw new Stop(`git does not track ${SCRIPT_REL} in ${root}`);
  // Every path the run deletes, builds in, copies from or runs: a link left at one would lead it somewhere else.
  // Gradle's state paths (E08 of PR #123): its project cache, Kotlin's, and each project's build folder.
  const used = ['native-dist', OUT_REL, 'native', ANDROID, `${ANDROID}/gradlew`, KIT, 'scripts/write-native-manifest.mjs', 'compat.json'];
  used.push(`${ANDROID}/.gradle`, `${ANDROID}/.kotlin`, `${ANDROID}/build`);
  for (const e of ENGINES) used.push(`${ANDROID}/detekt-${e}`, `${ANDROID}/detekt-${e}/build`, `${ANDROID}/detekt-${e}/build/libs`, jarRel(e));
  for (const u of used) if (isLink(path.join(root, u))) throw new Stop(`${u} is a symbolic link; remove it, the build follows no link there`);
  if (!existsSync(path.join(root, ANDROID, 'gradlew')) || !existsSync(path.join(root, 'scripts/write-native-manifest.mjs'))) throw new Stop(`${root} is not the izzy-ds repository`);
  const javaHome = checkOnly ? undefined : checkJava(root, env);
  const copies = payload(root, env, kitGlobs(root, env));
  for (const [file] of copies) checkSource(root, file);
  return { root, env, manifest, checkOnly, javaHome, copies };
}

/** Every path under `dir` that is not a folder, as sorted POSIX paths relative to it; a link is one, never followed. */
function filesUnder(dir, rel = '') {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(dir, p) : [p];
  }).sort();
}

/** What is wrong with native-dist/android/ as the output of a build of this checkout; empty when nothing is. */
function payloadProblems({ root, copies }) {
  const out = path.join(root, OUT_REL);
  if (!existsSync(out) || !lstatSync(out).isDirectory()) return [`${OUT_REL} is not a folder`];
  const sources = new Map([...ENGINES.map((e) => [jarName(e), null]), ...copies.map(([file, target]) => [target, file])]);
  const held = filesUnder(out);
  const found = held.filter((f) => sources.has(f) && lstatSync(path.join(out, f)).isFile());
  const problems = held.filter((f) => !found.includes(f)).map((f) => `${OUT_REL}/${f} is not a file the build writes`);
  for (const [target, source] of sources) {
    if (!found.includes(target)) problems.push(`${OUT_REL}/${target} is missing`);
    else if (source === null && lstatSync(path.join(out, target)).size === 0) problems.push(`${OUT_REL}/${target} is empty`);
    else if (source !== null && !readFileSync(path.join(out, target)).equals(readFileSync(path.join(root, source)))) problems.push(`${OUT_REL}/${target} differs from ${source}`);
  }
  return problems;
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
  if (ready.checkOnly) {
    const problems = payloadProblems(ready);
    for (const p of problems) say(p);
    if (problems.length === 0) process.stdout.write(`${NAME}: ${OUT_REL}/ holds the ${ENGINES.length + ready.copies.length} files a build writes\n`);
    return problems.length === 0 ? 0 : 1;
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
