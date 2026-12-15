// Android project detection (Plan 6 Tasks 1, 11). Read-only. It claims only a Jetpack Compose app: a module that applies
// the Android application plugin and uses Compose (the Compose compiler plugin, or the older `buildFeatures { compose =
// true }`). An Android app that is not a Compose app (React Native, Flutter, Capacitor, a Views app) is not claimed, so
// `init` in such a repository goes on without Android. Every Gradle file is read by tokens (the install's lexer and its
// catalog reader), so a comment or a string is never a declaration. `--platforms android` never depends on this.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { blocksNamed, dialectOf, GradleScriptError, lexGradle, type Token } from './gradle-script.js';
import { parseCatalog } from './install-catalog.js';
import { libsUnreadable, scanTokens, type CatalogRef } from './install-project.js';

const SKIP = new Set(['node_modules', '.git', '.izzy-ds', 'build']);
const SETTINGS = new Set(['settings.gradle', 'settings.gradle.kts']);
const MAX_DEPTH = 2;

async function entries(dir: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const list = await readdir(dir, { withFileTypes: true });
    return list
      .map((e) => ({ name: e.name, dir: e.isDirectory(), file: e.isFile() }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}

/** The repo-relative POSIX directory ('.' for the root) holding settings.gradle(.kts), nearest first, depth <= 2. */
export async function findGradleRoot(root: string): Promise<string | null> {
  let level: string[] = ['.'];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const rel of level) {
      const list = await entries(path.join(root, rel));
      if (list.some((e) => e.file && SETTINGS.has(e.name))) return rel;
      for (const e of list) if (e.dir && !SKIP.has(e.name)) next.push(rel === '.' ? e.name : `${rel}/${e.name}`);
    }
    level = next;
  }
  return null;
}

const APPLICATION = 'com.android.application';
const COMPOSE_PLUGIN = 'org.jetbrains.kotlin.plugin.compose';

// Every Gradle script under the Gradle root, at any depth (the depth limit is findGradleRoot's); links are not followed.
async function gradleFiles(root: string, rel: string, out: string[]): Promise<void> {
  const join = (n: string) => (rel === '.' ? n : `${rel}/${n}`);
  for (const e of await entries(path.join(root, rel))) {
    if (e.file && (e.name.endsWith('.gradle') || e.name.endsWith('.gradle.kts'))) out.push(join(e.name));
    else if (e.dir && !SKIP.has(e.name)) await gradleFiles(root, join(e.name), out);
  }
}

async function textOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch {
    return null; // missing or unreadable: not evidence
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

// `kotlin("plugin.compose")`: the Kotlin DSL's short form of the Compose compiler plugin's id.
function kotlinComposeShortcut(tokens: Token[]): boolean {
  return tokens.some((t, k) => t.kind === 'ident' && t.text === 'kotlin' && tokens[k - 1]?.text !== '.' && tokens[k + 1]?.text === '(' && tokens[k + 2]?.value === 'plugin.compose' && tokens[k + 3]?.text === ')');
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
  return pluginIds.some((p) => p.id === COMPOSE_PLUGIN) || kotlinComposeShortcut(tokens) || buildFeaturesCompose(tokens);
}

// The default `libs` catalog, when the settings leave it the one Gradle builds (the install's own rule).
async function libsCatalog(root: string, gradleRoot: string): Promise<CatalogRef | null> {
  const join = (n: string) => (gradleRoot === '.' ? n : `${gradleRoot}/${n}`);
  for (const name of SETTINGS) {
    const text = await textOrNull(root, join(name));
    const tokens = text === null ? null : tokensOf(name, text);
    if (tokens !== null && libsUnreadable(join(name), tokens) !== null) return null;
  }
  const file = join('gradle/libs.versions.toml');
  const text = await textOrNull(root, file);
  return text === null ? null : { file, catalog: parseCatalog(text) };
}

/**
 * A Jetpack Compose app: `.izzy-ds/config.json` configures `platforms.android`, or a Gradle script under the Gradle root
 * applies `com.android.application` and the Compose compiler plugin (by id, `kotlin("plugin.compose")` or an alias of
 * the `libs` catalog), or turns on `buildFeatures.compose`.
 */
export async function detectAndroid(root: string): Promise<boolean> {
  try {
    if ((await loadConfig(root)).platforms.android !== undefined) return true;
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err; // no config: look at the Gradle files
  }
  const gradleRoot = await findGradleRoot(root);
  if (gradleRoot === null) return false;
  const libs = await libsCatalog(root, gradleRoot);
  const files: string[] = [];
  await gradleFiles(root, gradleRoot, files);
  for (const f of files) {
    const text = await textOrNull(root, f);
    const tokens = text === null ? null : tokensOf(f, text);
    if (tokens !== null && isComposeApp(f, tokens, libs)) return true;
  }
  return false;
}
