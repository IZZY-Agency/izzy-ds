// Android project detection (Plan 6 Tasks 1, 11). Read-only. It claims only a Jetpack Compose app: a module that applies
// the Android application plugin and uses Compose (the Compose compiler plugin, or the older `buildFeatures { compose =
// true }`). An Android app that is not a Compose app (React Native, Flutter, Capacitor, a Views app) is not claimed, so
// `init` in such a repository goes on without Android. Every Gradle file is read by tokens (the install's lexer and its
// catalog reader), so a comment or a string is never a declaration. `--platforms android` never depends on this.
// The scripts read are those of the projects the settings include and the root project's (the install's own membership
// reader), so a Compose sample the build does not include is not this build's app (review F3). When the settings can't
// be read for certain, every script of the build is read instead, never inside a nested build (a folder with a settings
// file of its own) or a cache folder; either way detection stops at the first Compose app.
// It is a cheap guess, with two limits (review F2): a plugin alias is resolved only through the default `libs` catalog
// (gradle/libs.versions.toml), so an alias of a catalog with another name is no evidence; and only the module's own
// script is read, so Compose (or the application plugin) applied through a convention plugin in build-logic or buildSrc
// is not seen. The membership reader sees literal `include`s only, so projects a settings file adds through its own
// functions are not read either. Such a project gives the platform explicitly: `init --platforms android`.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Detection } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { gapsOnce, listingGap, type RepoGap } from '../../core/glob.js';
import { projectFileGap } from '../project-files.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { blocksNamed, dialectOf, endsStatement, GradleScriptError, lexGradle, mentions, startsStatement, type Token } from './gradle-script.js';
import { parseCatalog } from './install-catalog.js';
import { applyFalseAfter, libsUnreadable, scanTokens, settingsMembership, type CatalogRef } from './install-project.js';

const SKIP = new Set(['node_modules', '.git', '.izzy-ds', 'build', '.gradle', '.idea', '.kotlin']);
const SETTINGS = new Set(['settings.gradle', 'settings.gradle.kts']);
const MAX_DEPTH = 2;

// The entries of a folder, sorted; none when it is gone. One that can't be listed has none either, and is put in `gaps`
// (issue #253). Its own listing, not walkRepo's: the search goes level by level, stops at its answer and never enters
// another build, where the walk reads the whole tree.
async function entries(root: string, rel: string, gaps: RepoGap[]): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const list = await readdir(path.join(root, rel), { withFileTypes: true });
    return list
      .map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    const gap = await listingGap(root, rel, err);
    if (gap === null) throw err;
    gaps.push(gap);
    return [];
  }
}

/** The repo-relative POSIX directory ('.' for the root) holding settings.gradle(.kts), nearest first, depth <= 2; what it could not look in goes to `gaps`. */
export async function findGradleRoot(root: string, gaps: RepoGap[]): Promise<string | null> {
  let level: string[] = ['.'];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const rel of level) {
      const list = await entries(root, rel, gaps);
      if (list.some((e) => e.file && SETTINGS.has(e.name))) return rel;
      for (const e of list) if (e.dir && !SKIP.has(e.name)) next.push(rel === '.' ? e.name : `${rel}/${e.name}`);
    }
    level = next;
  }
  return null;
}

const APPLICATION = 'com.android.application';
const COMPOSE_PLUGIN = 'org.jetbrains.kotlin.plugin.compose';

// The walk, when the settings can't be read for certain: every Gradle script under the Gradle root, at any depth (the
// depth limit is findGradleRoot's), never inside a folder holding a settings file of its own (another build); links are
// not followed. It stops at the first script `found` accepts.
async function walkScripts(root: string, rel: string, gaps: RepoGap[], named: ReadonlySet<string>, found: (file: string, text: string) => Promise<boolean>, nested = false): Promise<boolean> {
  const join = (n: string) => (rel === '.' ? n : `${rel}/${n}`);
  const list = await entries(root, rel, gaps);
  if (nested && list.some((e) => e.file && SETTINGS.has(e.name))) return false;
  for (const e of list) {
    if (!e.file || !(e.name.endsWith('.gradle') || e.name.endsWith('.gradle.kts')) || SETTINGS.has(e.name)) continue;
    const text = await textOrNull(root, join(e.name), gaps, named);
    if (text !== null && (await found(join(e.name), text))) return true;
  }
  for (const e of list) if (e.dir && !SKIP.has(e.name) && (await walkScripts(root, join(e.name), gaps, named, found, true))) return true;
  return false;
}

// `named`: the build files the settings name themselves (namedBuildFiles). A file in a folder detection
// never enters is no gap, though settings may include a module from one (review 1 of #329, finding 6).
async function textOrNull(root: string, rel: string, gaps: RepoGap[], named?: ReadonlySet<string>): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    const gap = await projectFileGap(root, rel, err, { generated: SKIP, named: named?.has(rel) }); // a module's folder is read by name, never listed
    if (gap !== null) gaps.push(gap);
    return null; // not evidence
  }
}

function tokensOf(rel: string, text: string): Token[] | null {
  try {
    return lexGradle(text, dialectOf(rel));
  } catch (err) {
    if (err instanceof GradleScriptError) return null; // a file the lexer can't read for certain is not evidence
    throw err;
  }
}

// `kotlin("plugin.compose")`, not followed by `apply false`: the Kotlin DSL's short form of the Compose compiler plugin's id.
function kotlinComposeShortcut(tokens: Token[]): boolean {
  return tokens.some((t, k) => t.kind === 'ident' && t.text === 'kotlin' && tokens[k - 1]?.text !== '.' && tokens[k + 1]?.text === '(' && tokens[k + 2]?.value === 'plugin.compose' && tokens[k + 3]?.text === ')' && !applyFalseAfter(tokens, k + 2));
}

// `compose = true`, `compose true` or `compose(true)` from token k (the `compose` name).
function setsTrue(tokens: Token[], k: number): boolean {
  const a = tokens[k + 1];
  const b = tokens[k + 2];
  if (a?.text === '=' || a?.text === '(') return b?.kind === 'ident' && b.text === 'true' && (a.text === '=' || tokens[k + 3]?.text === ')');
  return a?.kind === 'ident' && a.text === 'true';
}

// The older switch: `compose = true` directly inside a `buildFeatures { }` block, or `buildFeatures.compose = true`.
function buildFeaturesCompose(tokens: Token[]): boolean {
  const blocks = blocksNamed(tokens, 'buildFeatures');
  return tokens.some((t, k) => {
    if (t.kind !== 'ident' || t.text !== 'compose' || !setsTrue(tokens, k)) return false;
    if (tokens[k - 1]?.text === '.') return tokens[k - 2]?.text === 'buildFeatures';
    return blocks.some((b) => k > b.open && k < b.close && t.depth === tokens[b.open]!.depth + 1);
  });
}

/** Whether a Gradle script applies the application plugin (not `apply false`) and uses Compose. */
function isComposeApp(rel: string, tokens: Token[], libs: CatalogRef | null): boolean {
  const { requests, pluginIds } = scanTokens(rel, tokens, libs);
  if (!requests.some((r) => r.id === APPLICATION && !r.applyFalse)) return false;
  return pluginIds.some((p) => p.id === COMPOSE_PLUGIN && !p.applyFalse) || kotlinComposeShortcut(tokens) || buildFeaturesCompose(tokens);
}

// The settings file of the Gradle root and its tokens; null when there is none, both names are there (Gradle reads one, and
// the install refuses), or the lexer can't read it for certain.
async function settingsOf(root: string, gradleRoot: string, gaps: RepoGap[]): Promise<{ file: string; tokens: Token[] } | null> {
  const join = (n: string) => (gradleRoot === '.' ? n : `${gradleRoot}/${n}`);
  const found: { file: string; tokens: Token[] | null }[] = [];
  for (const name of SETTINGS) {
    const text = await textOrNull(root, join(name), gaps);
    if (text !== null) found.push({ file: join(name), tokens: tokensOf(name, text) });
  }
  const only = found.length === 1 ? found[0]! : null;
  return only === null || only.tokens === null ? null : { file: only.file, tokens: only.tokens };
}

// The value a statement gives `buildFileName` at token k: a complete literal that is a plain file name, else null (a template,
// a longer expression, a path).
function buildFileNameAt(tokens: readonly Token[], k: number): string | null {
  const v = tokens[k + 1]?.text === '=' ? k + 2 : k + 1;
  const value = tokens[v]?.kind === 'string' && endsStatement(tokens, v) ? tokens[v]!.value : null;
  return typeof value === 'string' && !value.includes('/') ? value : null;
}

// The path of the project whose member token k is: `project(":app").<k>`; ':' for `rootProject.<k>`; null for any other.
// `at` is where that expression starts.
function projectOf(tokens: readonly Token[], k: number): { project: string; at: number } | null {
  if (tokens[k - 1]?.text !== '.') return null;
  if (tokens[k - 2]?.text === 'rootProject') return { project: ':', at: k - 2 };
  const project = tokens[k - 3]?.value;
  const called = tokens[k - 2]?.text === ')' && tokens[k - 4]?.text === '(' && tokens[k - 5]?.text === 'project';
  return called && typeof project === 'string' && project.startsWith(':') ? { project, at: k - 5 } : null;
}

// Where `rootProject.children.forEach {` starts (or `.each {`), when what its block does to each child, `it` or the name the
// block gives it, is the statement that sets the member at token k; else null.
function everyChildAt(tokens: readonly Token[], k: number): number | null {
  if (tokens[k]!.depth !== 1 || tokens[k - 1]?.text !== '.') return null;
  let open = k;
  while (tokens[open]!.depth !== 0) open--;
  const at = open - 5;
  if (at < 0 || !/^rootProject\.children\.(each|forEach)\{$/.test(tokens.slice(at, open + 1).map((t) => t.text).join('')) || !startsStatement(tokens, at)) return null;
  const named = tokens[open + 2]?.text === '-' && tokens[open + 3]?.text === '>';
  if (tokens[k - 2]?.text !== (named ? tokens[open + 1]!.text : 'it')) return null;
  if (k - 2 !== open + (named ? 4 : 1) && !startsStatement(tokens, k - 2)) return null;
  return tokens.slice(open, k).some((t) => t.text === 'return') ? null : at; // it may leave a child out
}

/**
 * The build files (repo-relative POSIX) the settings give a project by name: `project(":app").buildFileName = "app.gradle.kts"`,
 * the same of `rootProject`, or of every child of the root project (`rootProject.children.forEach { it.buildFileName = … }`).
 * Only what is certain: the last word on a project is a statement no condition holds, with a complete literal that is a plain
 * file name, and the project's folder is the one its path gives. Any other mention of a build file name may be of any project,
 * so what was said before it does not count (review 2 of #329, finding 1).
 */
function namedBuildFiles({ file, tokens }: { file: string; tokens: Token[] }, gradleRoot: string): Set<string> {
  const moved: string[] = [];
  for (const k of mentions(tokens, 'projectDir')) {
    const of = projectOf(tokens, k);
    if (of?.project === ':' && tokens[k + 1]?.text !== '=') continue; // the root's folder, read
    if (of === null || of.project === ':') return new Set(); // it may move any project
    moved.push(of.project);
  }
  if (mentions(tokens, 'includeFlat').length > 0) return new Set(); // a project beside the root's folder
  const names = new Map<string, string | null>();
  for (const k of mentions(tokens, 'buildFileName')) {
    const name = buildFileNameAt(tokens, k);
    const of = projectOf(tokens, k);
    const every = everyChildAt(tokens, k);
    const modules = every === null ? null : settingsMembership(file, tokens.slice(0, every), gradleRoot).modules; // those included by then
    if (of !== null && tokens[of.at]!.depth === 0 && startsStatement(tokens, of.at)) names.set(of.project, name);
    else if (modules !== null) for (const child of [...modules.keys()].filter((p) => p.lastIndexOf(':') === 0)) names.set(child, name);
    else names.clear();
  }
  const known = [...names].filter(([p, name]) => name !== null && !moved.some((m) => p === m || p.startsWith(`${m}:`)));
  return new Set(known.map(([p, name]) => path.posix.join(gradleRoot, ...p.split(':'), name!)));
}

/**
 * The folders (repo-relative POSIX) of the root project and of every project the settings at `gradleRoot` include, root
 * first, read by the install's membership reader; null when the settings can't be read for certain (no settings file,
 * both names, a lexer failure, an include that is not literal, or a statement that moves a project). Without `settings`
 * it reads them itself, and what keeps it from that goes to `gaps`.
 */
export async function buildProjectFolders(root: string, gradleRoot: string, gaps: RepoGap[], settings?: { file: string; tokens: Token[] } | null): Promise<string[] | null> {
  const read = settings === undefined ? await settingsOf(root, gradleRoot, gaps) : settings;
  const membership = read === null ? null : settingsMembership(read.file, read.tokens, gradleRoot);
  if (membership === null || membership.modules === null || membership.unread !== null) return null;
  return [gradleRoot, ...membership.modules.values()];
}

// The default `libs` catalog, when the settings leave it the one Gradle builds (the install's own rule).
async function libsCatalog(root: string, gradleRoot: string, gaps: RepoGap[], settings: { file: string; tokens: Token[] } | null): Promise<CatalogRef | null> {
  if (settings !== null && libsUnreadable(settings.file, settings.tokens) !== null) return null;
  const file = gradleRoot === '.' ? 'gradle/libs.versions.toml' : `${gradleRoot}/gradle/libs.versions.toml`;
  const text = await textOrNull(root, file, gaps);
  return text === null ? null : { file, catalog: parseCatalog(text) };
}

/**
 * A Jetpack Compose app: `.izzy-ds/config.json` configures `platforms.android`, or the build file of the root project or
 * of a project the settings include applies `com.android.application` and the Compose compiler plugin (by id,
 * `kotlin("plugin.compose")` or an alias of the `libs` catalog, never with `apply false`), or turns on
 * `buildFeatures.compose`.
 */
export async function detectAndroid(root: string): Promise<Detection> {
  try {
    if ((await loadConfig(root)).platforms.android !== undefined) return { found: true, gaps: [] };
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look at the Gradle files
  }
  const gaps: RepoGap[] = [];
  const found = await holdsComposeApp(root, gaps);
  return { found, gaps: gapsOnce(gaps) };
}

async function holdsComposeApp(root: string, gaps: RepoGap[]): Promise<boolean> {
  const gradleRoot = await findGradleRoot(root, gaps);
  if (gradleRoot === null) return false;
  const settings = await settingsOf(root, gradleRoot, gaps);
  const libs = await libsCatalog(root, gradleRoot, gaps, settings);
  const isApp = async (f: string, text: string): Promise<boolean> => {
    const tokens = tokensOf(f, text);
    return tokens !== null && isComposeApp(f, tokens, libs);
  };
  const folders = await buildProjectFolders(root, gradleRoot, gaps, settings);
  if (folders === null) return walkScripts(root, gradleRoot, gaps, settings === null ? new Set() : namedBuildFiles(settings, gradleRoot), isApp);
  for (const dir of folders) {
    const join = (n: string) => (dir === '.' ? n : `${dir}/${n}`);
    // Gradle's default build file names, the Kotlin one first (the install's buildFileIn)
    for (const name of ['build.gradle.kts', 'build.gradle']) {
      const text = await textOrNull(root, join(name), gaps);
      if (text === null) continue;
      if (await isApp(join(name), text)) return true;
      break;
    }
  }
  return false;
}
