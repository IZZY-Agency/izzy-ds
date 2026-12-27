// Reading an Android project for the install (Plan 6 Task 11): the Gradle root, the one module, its variant, and what the
// project's Gradle files request that decides whether the kit can be installed (the Android Gradle plugin and Roborazzi
// versions, the kit's own id). Every Gradle file is read through the lexer, so a comment or a string is never code; what
// can't be read for certain is a refusal when the install must edit it, and a `next` line when it is only checked.
// Never guesses which module, variant or namespace: when there is not exactly one answer it refuses and names the option.
import path from 'node:path';
import { lookedElsewhere } from '../../check/gaps.js';
import type { Config } from '../../core/config.js';
import { gapsOnce, readingGap, type RepoGap } from '../../core/glob.js';
import { androidOptionsFrom } from './options.js';
import { inConfig, yours } from '../../core/option-refusal.js';

/** What the gradleRoot option's value is, for a retry whose value is the developer's to choose (review codex-1 #4). */
export const ROOT_MEANS = 'the folder that holds the settings.gradle(.kts) of the Android build';
import { AndroidInstallError, refuseLinks, unlisted, whyUnread, type ProjectFiles } from './install-io.js';
import { accessorOf, moduleOf, parseCatalog, pluginIdOf, versionOf, type Catalog, type CatalogEntry } from './install-catalog.js';
import { blocksNamed, dialectOf, GradleScriptError, lexGradle, mentions, startsStatement, type Token } from './gradle-script.js';

export const KIT_ID = 'agency.izzy.ds.android';
export const KIT_DIR_REL = '.izzy-ds/android';
export const ROBORAZZI_ID = 'io.github.takahirom.roborazzi';
const ROBORAZZI_PLUGIN_MODULE = 'io.github.takahirom.roborazzi:roborazzi-gradle-plugin';
const AGP_MODULE = 'com.android.tools.build:gradle';
// plugins izzy-ds knows add no flavor and keep the tests on debug; any other may (a convention plugin), and may name another manifest
export const KNOWN_PLUGIN = /^(com\.android\.|org\.jetbrains\.kotlin\.|agency\.izzy\.ds\.android$|io\.github\.takahirom\.roborazzi$)/;
// what in a module's build file may change its variants: without the variant option, the install refuses and names it
export const VARIANT_SHAPERS = ['productFlavors', 'flavorDimensions', 'testBuildType', 'androidComponents', 'beforeVariants', 'variantFilter'];
const SKIP_DIRS = new Set(['build', '.gradle', 'node_modules', '.git', '.izzy-ds', '.idea', '.kotlin', '.github']);
const MAX_FILES = 3000;
const SETTINGS_NAMES = ['settings.gradle.kts', 'settings.gradle'];

export interface Ver {
  text: string | null;
  unreadable: boolean;
  file: string; // where the version is written
  line: number;
}
export interface Request {
  kind: 'agp' | 'roborazzi';
  id: string;
  file: string; // the file that requests it
  line: number;
  k: number; // the token index of the request (-1 in a catalog)
  version: Ver | null; // null: asked for without a version
  applyFalse: boolean;
}
/** A plugin alias izzy-ds could not resolve: the catalog it names is not one it reads, or has no such entry. */
export interface Unresolved {
  file: string;
  line: number;
  k: number; // token index of the request
  expr: string; // the alias expression, e.g. tools.plugins.lint
  applyFalse: boolean; // requested with apply false: never what makes its project an app
}
export interface KitMention {
  file: string;
  line: number;
  k: number; // token index (-1 in a catalog)
}
export interface ScannedFile {
  rel: string;
  text: string;
  tokens: Token[] | null;
  lexError: string | null;
  requests: Request[];
  kit: KitMention[];
  unresolved: Unresolved[];
  pluginIds: { id: string; line: number; applyFalse: boolean }[]; // every plugin id the file requests by a literal or a resolved alias
}
export interface Project {
  gradleRoot: string;
  settingsFile: string;
  settingsText: string;
  settingsTokens: Token[];
  module: string; // ':app'
  moduleDir: string;
  moduleFile: string;
  moduleText: string;
  moduleTokens: Token[];
  variant: string;
  scanned: ScannedFile[];
  next: string[];
}

const join = (a: string, b: string) => (a === '.' || a === '' ? b : `${a}/${b}`);
const rawOptions = (config: Config): Record<string, unknown> => (config.platforms.android?.options ?? {}) as Record<string, unknown>;

/** A refusal for a file izzy-ds can't read for certain. */
export function unreadable(file: string, err: GradleScriptError, byHand: string): AndroidInstallError {
  return new AndroidInstallError(file, `${file}, ${err.message}. izzy-ds edits a Gradle file only where it can read every comment, string and bracket for certain, so the install changes nothing. Make these changes by hand: ${byHand}`);
}

async function settingsIn(files: ProjectFiles, dir: string, gaps: RepoGap[]): Promise<string | null> {
  const names = (await files.list(dir, gaps)).filter((e) => !e.dir && SETTINGS_NAMES.includes(e.name)).map((e) => e.name);
  if (names.length === 2) {
    throw new AndroidInstallError(join(dir, 'settings.gradle'), `${join(dir, 'settings.gradle')} and ${join(dir, 'settings.gradle.kts')} are both there: Gradle reads only one, and izzy-ds will not guess which. Remove the one that is not used.`);
  }
  return names[0] === undefined ? null : join(dir, names[0]);
}

async function findRoot(files: ProjectFiles, config: Config, gaps: RepoGap[]): Promise<string> {
  const raw = rawOptions(config);
  if (Object.hasOwn(raw, 'gradleRoot')) {
    const dir = androidOptionsFrom(config).gradleRoot;
    if (dir !== '.') await refuseLinks(files.root, dir, true);
    return dir;
  }
  let level = ['.'];
  for (let depth = 0; depth <= 2 && level.length > 0; depth++) {
    const found: string[] = [];
    const next: string[] = [];
    for (const dir of level) {
      if ((await settingsIn(files, dir, gaps)) !== null) found.push(dir);
      // the same folder again: settingsIn has put its gap in `gaps`
      for (const e of await files.list(dir, [])) if (e.dir && !SKIP_DIRS.has(e.name)) next.push(join(dir, e.name));
    }
    if (found.length === 1) return found[0]!;
    if (found.length > 1) {
      throw new AndroidInstallError(found[0]!, (d) => `Gradle settings files are in ${found.join(' and ')}${lookedElsewhere(gapsOnce(gaps))}: izzy-ds will not guess which is the project. Set platforms.android.options.gradleRoot${inConfig(d)} to the one to install into.`, { key: 'gradleRoot', example: found[0]! });
    }
    level = next;
  }
  throw new AndroidInstallError('.', (d) => `no settings.gradle(.kts) is in the repository root or two levels below it${lookedElsewhere(gapsOnce(gaps))}. Set platforms.android.options.gradleRoot${inConfig(d)} to the folder that holds it.`, yours('gradleRoot', 'folder', ROOT_MEANS));
}

// The Gradle files of this build: every `*.gradle(.kts)` and `*.versions.toml` under the root, never inside a folder that
// holds a settings file of its own (another build: `otherBuilds` names its settings file).
async function walk(files: ProjectFiles, dir: string, depth: number, out: string[], otherBuilds: string[], gaps: RepoGap[]): Promise<void> {
  for (const e of await files.list(dir, gaps)) {
    if (out.length > MAX_FILES) return;
    if (e.dir) {
      if (SKIP_DIRS.has(e.name) || depth >= 10) continue;
      const sub = join(dir, e.name);
      const own = (await files.list(sub, [])).find((x) => !x.dir && SETTINGS_NAMES.includes(x.name));
      if (own !== undefined) otherBuilds.push(join(sub, own.name));
      else await walk(files, sub, depth + 1, out, otherBuilds, gaps); // which lists it again, and says it when it can't be
    } else if (/\.gradle(\.kts)?$/.test(e.name) || /\.versions\.toml$/.test(e.name)) out.push(join(dir, e.name));
  }
}

const COM_ANDROID = /^com\.android\./;
function isPluginIdContext(tokens: Token[], k: number): boolean {
  const prev = tokens[k - 1];
  const before = tokens[k - 2];
  if (prev === undefined) return false;
  if (prev.text === '(' && before?.text === 'id') return true;
  if (prev.kind === 'ident' && prev.text === 'id') return true;
  return (prev.text === ':' || prev.text === '=') && before?.text === 'plugin';
}

// The version written on a request whose last token is at `end` (the id's string, or the `)` closing `id(…)` or
// `alias(…)`): ` version "x"`, ` version("x")` or the dotted `.version("x")`.
function versionAfter(tokens: Token[], end: number, file: string): Ver | null {
  let j = end + 1;
  const dotted = tokens[j]?.text === '.' && tokens[j]?.kind === 'punct';
  if (dotted) j++;
  const t = tokens[j];
  if (t === undefined || t.kind !== 'ident' || t.text !== 'version' || (!dotted && t.line > tokens[end]!.endLine && startsStatement(tokens, j))) return null;
  j++;
  if (tokens[j]?.text === '(') j++;
  const v = tokens[j];
  if (v?.kind === 'string' && v.value !== null && v.value !== undefined) return { text: v.value, unreadable: false, file, line: v.line };
  return { text: null, unreadable: true, file, line: (v ?? t).line };
}
// The last token of the request whose id string is at `k`: the `)` of `id("…")`, or the string itself.
const requestEnd = (tokens: Token[], k: number): number => (tokens[k - 1]?.text === '(' && tokens[k + 1]?.text === ')' ? k + 1 : k);

/** Whether the plugin request whose token is at `k` ends in `apply false` (or `apply(false)`). */
export function applyFalseAfter(tokens: Token[], k: number): boolean {
  for (let j = k + 1; j < tokens.length; j++) {
    if (startsStatement(tokens, j) && tokens[j]!.text !== '.') return false;
    if (tokens[j]!.text === 'apply') {
      const n = tokens[j + 1];
      if (n?.text === 'false' || (n?.text === '(' && tokens[j + 2]?.text === 'false')) return true;
    }
  }
  return false;
}

function kindOf(id: string): Request['kind'] | null {
  if (COM_ANDROID.test(id)) return 'agp';
  return id === ROBORAZZI_ID ? 'roborazzi' : null;
}

export interface CatalogRef {
  file: string;
  catalog: Catalog;
}

// `name.a.b…` from token k (an identifier not after a `.`): the parts, and the index after the last one.
function dottedFrom(tokens: Token[], k: number): { parts: string[]; end: number } {
  const parts: string[] = [];
  let j = k;
  while (tokens[j]?.kind === 'ident') {
    parts.push(tokens[j]!.text);
    j++;
    if (tokens[j]?.text === '.' && tokens[j + 1]?.kind === 'ident') j++;
    else break;
  }
  return { parts, end: j };
}

/** What a Gradle file requests: plugins by id or alias (of the readable `libs` catalog only), classpath strings and `libs` libraries. */
export function scanTokens(rel: string, tokens: Token[], libs: CatalogRef | null): Pick<ScannedFile, 'requests' | 'kit' | 'unresolved' | 'pluginIds'> {
  const requests: Request[] = [];
  const kit: KitMention[] = [];
  const unresolved: Unresolved[] = [];
  const pluginIds: ScannedFile['pluginIds'] = [];
  const catalogVersion = (entry: CatalogEntry): Ver | null => {
    const v = versionOf(libs!.catalog, entry);
    return v.text !== null || v.unreadable ? { ...v, file: libs!.file } : null;
  };
  const plugins = blocksNamed(tokens, 'plugins'); // a module's, or the settings' `pluginManagement { plugins { } }`
  tokens.forEach((t, k) => {
    if (t.kind === 'string') {
      const v = t.value;
      if (v === null || v === undefined) {
        if (t.text.includes(KIT_ID)) kit.push({ file: rel, line: t.line, k });
        return;
      }
      if (v === KIT_ID) kit.push({ file: rel, line: t.line, k });
      if (isPluginIdContext(tokens, k)) {
        pluginIds.push({ id: v, line: t.line, applyFalse: applyFalseAfter(tokens, k) });
        const kind = kindOf(v);
        if (kind !== null) requests.push({ kind, id: v, file: rel, line: t.line, k, version: versionAfter(tokens, requestEnd(tokens, k), rel), applyFalse: applyFalseAfter(tokens, k) });
      }
      const agp = /^com\.android\.tools\.build:gradle:([^:]+)$/.exec(v);
      if (agp !== null) requests.push({ kind: 'agp', id: AGP_MODULE, file: rel, line: t.line, k, version: { text: agp[1]!, unreadable: false, file: rel, line: t.line }, applyFalse: false });
      const robo = /^io\.github\.takahirom\.roborazzi:roborazzi-gradle-plugin:([^:]+)$/.exec(v);
      if (robo !== null) requests.push({ kind: 'roborazzi', id: ROBORAZZI_PLUGIN_MODULE, file: rel, line: t.line, k, version: { text: robo[1]!, unreadable: false, file: rel, line: t.line }, applyFalse: false });
      return;
    }
    if (t.kind !== 'ident' || (k > 0 && tokens[k - 1]!.text === '.')) return;
    if (t.text === 'alias' && tokens[k + 1]?.text === '(') {
      const { parts, end } = dottedFrom(tokens, k + 2);
      const close = tokens[end]?.text === ')' ? end : -1;
      const expr = parts.join('.');
      const entry =
        libs !== null && close > 0 && parts[0] === 'libs' && parts[1] === 'plugins'
          ? [...(libs.catalog.tables.plugins?.entries() ?? [])].find(([key]) => accessorOf(key) === parts.slice(2).join('.'))
          : undefined;
      // a plugin request inside a plugins block only: anywhere else it is a helper of the file's own that has the name
      const asks = plugins.some((b) => k > b.open && k < b.close);
      if (entry === undefined) {
        if (asks) unresolved.push({ file: rel, line: t.line, k, expr: expr === '' ? 'alias(…)' : expr, applyFalse: applyFalseAfter(tokens, k) });
        return;
      }
      const id = pluginIdOf(entry[1]);
      if (id === KIT_ID) kit.push({ file: rel, line: t.line, k }); // a mention of the kit wherever it stands
      if (!asks) return;
      if (id !== null) pluginIds.push({ id, line: t.line, applyFalse: applyFalseAfter(tokens, k) });
      const kind = id === null ? null : kindOf(id);
      // the version on the request goes before the catalog's
      if (id !== null && kind !== null) requests.push({ kind, id, file: rel, line: t.line, k, version: versionAfter(tokens, close, rel) ?? catalogVersion(entry[1]), applyFalse: applyFalseAfter(tokens, k) });
      return;
    }
    // a library of the libs catalog named in code (a buildscript classpath, say): the Android Gradle plugin or Roborazzi's
    if (t.text === 'libs' && libs !== null && !(tokens[k - 1]?.text === '(' && tokens[k - 2]?.text === 'alias')) {
      const { parts } = dottedFrom(tokens, k);
      if (parts.length < 2 || ['plugins', 'versions', 'bundles'].includes(parts[1]!)) return;
      const entry = [...(libs.catalog.tables.libraries?.entries() ?? [])].find(([key]) => accessorOf(key) === parts.slice(1).join('.'));
      const m = entry === undefined ? null : moduleOf(entry[1]);
      const kind = m === AGP_MODULE ? 'agp' : m === ROBORAZZI_PLUGIN_MODULE ? 'roborazzi' : null;
      if (kind !== null && m !== null) requests.push({ kind, id: m, file: rel, line: t.line, k, version: catalogVersion(entry![1]), applyFalse: false });
    }
  });
  return { requests, kit, unresolved, pluginIds };
}

function catalogKit(rel: string, text: string): KitMention[] {
  const kit: KitMention[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, i) => {
    const code = line.replace(/#.*$/, '');
    if (code.includes(KIT_ID)) kit.push({ file: rel, line: i + 1, k: -1 });
  });
  return kit;
}

/**
 * Why the default `libs` catalog (gradle/libs.versions.toml) is not the one Gradle builds, or null when it is: the
 * settings rename the default catalog, or create or import one named `libs` (or one whose name izzy-ds can't read).
 * Another catalog beside it leaves it readable.
 */
export function libsUnreadable(settingsFile: string, tokens: Token[]): string | null {
  const renamed = mentions(tokens, 'defaultLibrariesExtensionName');
  if (renamed.length > 0) return `${settingsFile}, line ${tokens[renamed[0]!]!.line} renames the default version catalog (defaultLibrariesExtensionName)`;
  const blocks = blocksNamed(tokens, 'versionCatalogs');
  const all = mentions(tokens, 'versionCatalogs');
  if (all.length !== blocks.length) return `${settingsFile}, line ${tokens[all[0]!]!.line} configures versionCatalogs in a form izzy-ds does not read`;
  for (const b of blocks) {
    for (let k = b.open + 1; k < b.close; k++) {
      const t = tokens[k]!;
      const libsNamed = (t.kind === 'string' && t.value === 'libs') || (t.kind === 'ident' && t.text === 'libs' && tokens[k - 1]?.text !== '.');
      const arg = tokens[k + 2];
      const unnamed = t.kind === 'ident' && t.text === 'create' && tokens[k + 1]?.text === '(' && (arg?.kind !== 'string' || arg.value === null || arg.value === undefined);
      if (libsNamed || unnamed) return `${settingsFile}, line ${t.line} creates or imports a version catalog named libs (or one whose name izzy-ds cannot read)`;
    }
  }
  return null;
}

export interface Scan {
  files: ScannedFile[];
  otherBuilds: string[]; // settings files of other builds under the root, never walked into
  libs: CatalogRef | null; // the default catalog, when it is the one Gradle builds
}

/**
 * The text of a Gradle file or version catalog of the build, or null when there is none: the one reader for everything the
 * install decides from. The default catalog above all: from it come the plugins the aliases name (the kit's own, which an
 * edit would then request twice), the Android Gradle plugin's version (a refusal when it is too old) and the Compose BOM
 * an edit copies to the instrumented tests. One that is there and can't be read is a refusal, never an install without it
 * (issue #209). Which files a script applies is not followed, so a file no script names is one of them too.
 */
export async function gradleText(files: ProjectFiles, rel: string): Promise<string | null> {
  try {
    return await files.text(rel);
  } catch (err) {
    if (err instanceof AndroidInstallError) throw err;
    const gap = await readingGap(files.root, rel, err); // its folder blocks: a change to the file would not help
    if (gap !== null) throw unlisted(gap, `izzy-ds can't read ${rel}, which it needs to decide its edits`);
    throw new AndroidInstallError(rel, `${rel} could not be read (${whyUnread(files, err)}). izzy-ds reads every Gradle file and version catalog of this build to decide its edits, so the install changes nothing. Make ${rel} a file you can read, or move it out of the build's folder, and run the install again.`);
  }
}

// A Gradle file or version catalog as the checks read it; null when it is gone.
async function scanFile(files: ProjectFiles, rel: string, libs: CatalogRef | null): Promise<ScannedFile | null> {
  const text = await gradleText(files, rel);
  if (text === null) return null;
  if (rel.endsWith('.toml')) return { rel, text, tokens: null, lexError: null, requests: [], kit: catalogKit(rel, text), unresolved: [], pluginIds: [] };
  try {
    const tokens = lexGradle(text, dialectOf(rel));
    return { rel, text, tokens, lexError: null, ...scanTokens(rel, tokens, libs) };
  } catch (err) {
    if (!(err instanceof GradleScriptError)) throw err;
    return { rel, text, tokens: null, lexError: err.message, requests: [], kit: text.includes(KIT_ID) ? [{ file: rel, line: 1, k: -1 }] : [], unresolved: [], pluginIds: [] };
  }
}

export async function scanProject(files: ProjectFiles, gradleRoot: string, libsReadable: boolean, gaps: RepoGap[]): Promise<Scan> {
  const list: string[] = [];
  const otherBuilds: string[] = [];
  await walk(files, gradleRoot, 0, list, otherBuilds, gaps);
  for (const p of files.plannedUnder(gradleRoot)) if (/\.gradle(\.kts)?$|\.versions\.toml$/.test(p) && !list.includes(p) && !otherBuilds.some((o) => p.startsWith(`${path.posix.dirname(o)}/`))) list.push(p);
  if (list.length > MAX_FILES) {
    throw new AndroidInstallError(gradleRoot, `${gradleRoot} holds more than ${MAX_FILES} Gradle files: izzy-ds does not check a project that large. Set platforms.android.options.gradleRoot to a smaller folder, or install by hand.`, yours('gradleRoot', 'folder', `${ROOT_MEANS}, with no more than ${MAX_FILES} Gradle files under it`));
  }
  list.sort();
  const libsFile = join(gradleRoot, 'gradle/libs.versions.toml');
  const libsText = await gradleText(files, libsFile); // Gradle reads it wherever it exists, whatever the settings add or call it
  const libs: CatalogRef | null = libsReadable && libsText !== null ? { file: libsFile, catalog: parseCatalog(libsText) } : null;
  const out: ScannedFile[] = [];
  for (const rel of list) {
    const file = await scanFile(files, rel, libs);
    if (file !== null) out.push(file);
  }
  return { files: out, otherBuilds, libs };
}

/** The projects a settings file includes, and what it says about them. */
export interface Membership {
  modules: Map<string, string> | null; // literal includes: project path -> folder (repo-relative); null when an include is not literal
  unread: string | null; // why the modules can't be derived from the settings (file and line), or null
  movesAny: string | null; // a projectDir or buildFileName statement that names no project: it may move any module
  named: Map<string, number>; // project paths the settings name outside a literal include -> the line
}

// The string tokens of a literal `include(":a", ":b")` or Groovy `include ':a', ':b'` statement at `k`, or null.
function literalInclude(tokens: Token[], k: number): number[] | null {
  if (tokens[k]!.depth !== 0 || !startsStatement(tokens, k)) return null;
  let j = k + 1;
  const paren = tokens[j]?.text === '(';
  if (paren) j++;
  const out: number[] = [];
  for (;;) {
    const t = tokens[j];
    if (t?.kind !== 'string' || t.value === null || t.value === undefined) return null;
    out.push(j);
    j++;
    if (tokens[j]?.text !== ',') break;
    j++;
    if (paren && tokens[j]?.text === ')') break; // a trailing comma (Kotlin): include(":app",)
  }
  if (paren) {
    if (tokens[j]?.text !== ')') return null;
    j++;
  }
  if (j < tokens.length && tokens[j]!.text !== ';' && !startsStatement(tokens, j)) return null;
  return out;
}

const PROJECT_PATH = /^(:[^:\s/\\]+)+$/;

export function settingsMembership(file: string, tokens: Token[], gradleRoot: string): Membership {
  const modules = new Map<string, string>();
  let literal = true;
  let unread: string | null = null;
  let movesAny: string | null = null;
  const inInclude = new Set<number>();
  for (const k of [...mentions(tokens, 'include'), ...mentions(tokens, 'includeFlat')].sort((a, b) => a - b)) {
    const strings = tokens[k]!.text === 'include' ? literalInclude(tokens, k) : null;
    const paths = (strings ?? []).map((s) => {
      const v = tokens[s]!.value!;
      return v.startsWith(':') ? v : `:${v}`;
    });
    if (strings !== null && paths.every((p) => PROJECT_PATH.test(p))) {
      strings.forEach((s) => inInclude.add(s));
      for (const p of paths) {
        const parts = p.slice(1).split(':');
        for (let i = 1; i <= parts.length; i++) modules.set(`:${parts.slice(0, i).join(':')}`, join(gradleRoot, parts.slice(0, i).join('/')));
      }
      continue;
    }
    literal = false;
    unread ??= `${file}, line ${tokens[k]!.line}: an ${tokens[k]!.text} izzy-ds cannot read as a list of literal project paths`;
  }
  for (const k of [...mentions(tokens, 'projectDir'), ...mentions(tokens, 'buildFileName')].sort((a, b) => a - b)) {
    unread ??= `${file}, line ${tokens[k]!.line}: ${tokens[k]!.text} moves a project's folder or build file`;
    let s = k;
    while (s > 0 && !(tokens[s]!.depth === 0 && startsStatement(tokens, s))) s--;
    let e = k + 1;
    while (e < tokens.length && !(tokens[e]!.depth === 0 && startsStatement(tokens, e))) e++;
    let names = false;
    for (let i = s; i < e; i++) if (tokens[i]!.kind === 'string' && tokens[i - 1]?.text === '(' && tokens[i - 2]?.text === 'project') names = true;
    if (!names) movesAny ??= `${file}, line ${tokens[k]!.line}`;
  }
  // a top-level statement that holds an include (literal or not) and nothing that moves a project only includes
  for (const k of [...mentions(tokens, 'include'), ...mentions(tokens, 'includeFlat')]) {
    let s = k;
    while (s > 0 && !(tokens[s]!.depth === 0 && startsStatement(tokens, s))) s--;
    let e = k + 1;
    while (e < tokens.length && !(tokens[e]!.depth === 0 && startsStatement(tokens, e))) e++;
    const range = tokens.slice(s, e);
    if (range.some((t) => t.kind === 'ident' && (t.text === 'projectDir' || t.text === 'buildFileName'))) continue;
    for (let i = s; i < e; i++) inInclude.add(i);
  }
  const named = new Map<string, number>();
  tokens.forEach((t, i) => {
    if (t.kind !== 'string' || inInclude.has(i) || t.value === null || t.value === undefined) return;
    const inProject = tokens[i - 1]?.text === '(' && tokens[i - 2]?.text === 'project';
    if (!t.value.startsWith(':') && !inProject) return;
    const p = t.value.startsWith(':') ? t.value : `:${t.value}`;
    if (!named.has(p)) named.set(p, t.line);
  });
  return { modules: literal ? modules : null, unread, movesAny, named };
}

const parseVersion = (text: string): [number, number, number, boolean] | null => {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?(.*)$/.exec(text);
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3] ?? 0), m[4] !== ''];
};
function atLeast(a: readonly [number, number, number, boolean] | readonly [number, number, number], b: readonly [number, number, number, boolean] | readonly [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
  return true;
}

export const AGP_MIN = '9.2.0';
/** The oldest Compose the kit's test sources compile against, and the first Compose BOM that has it (compose-min.ts). */
export const COMPOSE_MIN = { uiTest: '1.11.0', bom: '2026.04.01' } as const;

/** What can reach the module's plugin classpath, for the version checks (M07): nothing else in the build is checked. */
export interface Reach {
  module: string; // ':app'
  gradleRoot: string;
  gradle: string; // the command the lines print: './gradlew' when the Gradle root has the wrapper, else 'gradle'
  buildSrc: boolean; // the Gradle root has a buildSrc folder, whose classpath buildEnvironment does not list
  files: string[]; // the files looked at, for the messages
  requests: Request[]; // from the module's build file, the root build file and the settings' pluginManagement
  unread: ScannedFile[]; // of those files, the ones izzy-ds could not read
  unresolved: Unresolved[]; // plugin aliases in those files izzy-ds could not resolve
  moduleRoborazzi: boolean; // the module itself asks for Roborazzi
}

/** The version checks of the three conditions: refusals for what is too old, `next` lines for what can't be read or found. */
export function versionProblems(reach: Reach, roborazziMin: string): { refuse: AndroidInstallError | null; next: string[] } {
  const next: string[] = [];
  const min = parseVersion(roborazziMin)!;
  const need = (kind: Request['kind']) => (kind === 'agp' ? `${AGP_MIN} or a later 9.x` : `${roborazziMin} or later`);
  // buildEnvironment lists a project's plugin classpath, the included builds' too, but not what buildSrc puts on it (a
  // real run: an Android Gradle plugin from buildSrc is missing there and listed by buildSrc's runtimeClasspath)
  const env =
    `\`${reach.gradle} ${reach.module}:buildEnvironment\` in ${reach.gradleRoot}` +
    (reach.buildSrc ? ` (it does not list what buildSrc puts on the classpath: for that, run \`${reach.gradle} :buildSrc:dependencies --configuration runtimeClasspath\` in ${reach.gradleRoot})` : '');
  for (const f of reach.unread) {
    next.push(`${f.rel}: izzy-ds could not read this file (${f.lexError}), so it did not check it for an Android Gradle plugin older than ${AGP_MIN} or a Roborazzi older than ${roborazziMin}. Run ${env} and check both: the kit needs ${need('agp')} and Roborazzi ${need('roborazzi')}.`);
  }
  for (const u of reach.unresolved) {
    next.push(`${u.file}, line ${u.line}: izzy-ds could not resolve the plugin alias ${u.expr} (it reads only the default libs catalog, gradle/libs.versions.toml), so it did not check which plugin and version it is. Run ${env} and check that the Android Gradle plugin is ${need('agp')} and Roborazzi ${need('roborazzi')}.`);
  }
  for (const r of reach.requests) {
    const what = r.kind === 'agp' ? 'the Android Gradle plugin' : 'Roborazzi';
    if (r.version === null) continue;
    const where = `${r.version.file}, line ${r.version.line}`;
    const v = r.version.text === null ? null : parseVersion(r.version.text);
    if (r.version.unreadable || v === null) {
      next.push(`${where}: the version of ${what} (${r.id}) can't be read as one plain version${r.version.text === null ? '' : ` (${r.version.text})`}. Check that it is ${need(r.kind)}: the kit does not work with an older one.`);
      continue;
    }
    const ok = r.kind === 'agp' ? v[0] === 9 && atLeast(v, [9, 2, 0]) : atLeast(v, min);
    if (!ok) {
      return {
        refuse: new AndroidInstallError(
          r.version.file,
          `${where}: ${what} ${r.version.text} (requested in ${r.file}, line ${r.line}) is not one the kit works with: it needs ${need(r.kind)}. ` +
            `Change the version to ${r.kind === 'agp' ? AGP_MIN : roborazziMin}${r.kind === 'agp' ? ' (or a later 9.x)' : ' or later'} in ${r.version.file}, check that the project still builds, and run the install again.`,
        ),
        next,
      };
    }
  }
  const versioned = (kind: Request['kind']) => reach.requests.some((r) => r.kind === kind && r.version !== null);
  if (!versioned('agp') && reach.unresolved.length === 0 && reach.unread.length === 0) {
    next.push(`izzy-ds found no version of the Android Gradle plugin in ${reach.files.join(', ')} (a convention plugin or another build may set it). Run ${env} and check that it is ${need('agp')}: the kit does not work with another one.`);
  }
  if (reach.moduleRoborazzi && !versioned('roborazzi')) {
    next.push(`izzy-ds found no version of Roborazzi in ${reach.files.join(', ')}. Run ${env} and check that it is ${need('roborazzi')}: the kit does not work with an older one.`);
  }
  return { refuse: null, next };
}

/**
 * The kit applied to the module puts its Roborazzi on the classpath the module's own subprojects inherit: one of them
 * asking for Roborazzi with a version of its own is refused by Gradle ("already on the classpath with an unknown
 * version", the K01 table). A sibling module is no conflict.
 */
export function roborazziUnderModule(descendants: ScannedFile[], moduleFile: string, kitLine: number, roborazzi: string): AndroidInstallError | null {
  for (const f of descendants) {
    const r = f.requests.find((q) => q.kind === 'roborazzi' && q.version !== null);
    if (r === undefined) continue;
    return new AndroidInstallError(
      f.rel,
      `${f.rel}, line ${r.line} asks for Roborazzi with a version of its own, and its project is inside the module the kit is applied to (${moduleFile}, line ${kitLine}: id("${KIT_ID}"), which brings Roborazzi ${roborazzi}). Gradle refuses that ("already on the classpath with an unknown version"). ` +
        `Consolidate before the install: drop the version from ${f.rel}, line ${r.line} (the project then uses the Roborazzi the kit puts on the classpath), or move that project out from under the module.`,
    );
  }
  return null;
}

/** The shapes Gradle refuses with the kit declared outside the module (the K01 table of the kit's review), and any other mention. `hidden`: the folders that may hold a project of the build and could not be looked in. */
export function kitMentionProblem(scanned: ScannedFile[], moduleFile: string, moduleDir: string, gradleRoot: string, moduleOwn: { k: number | null }, hidden: readonly RepoGap[]): AndroidInstallError | null {
  for (const f of scanned) {
    for (const m of f.kit) {
      if (f.rel === moduleFile && m.k === moduleOwn.k) continue;
      const tokens = f.tokens;
      const dir = path.posix.dirname(f.rel) === '.' ? '.' : path.posix.dirname(f.rel);
      const isAncestor = dir === gradleRoot || moduleDir.startsWith(dir === '.' ? '' : `${dir}/`);
      const statement = tokens !== null && m.k >= 0 ? rootDeclaration(tokens, m.k) : false;
      const base = `${f.rel}, line ${m.line}: the kit's plugin id ${KIT_ID}`;
      if (!(f.rel.endsWith('.kts') || f.rel.endsWith('.gradle')) || !isAncestor || !statement || f.rel === moduleFile) {
        return new AndroidInstallError(
          f.rel,
          `${base} is written here in a form izzy-ds does not edit around: anywhere but the exact line id("${KIT_ID}") in the plugins block of the module's own build file (${moduleFile}) — with apply false, a version, a catalog alias or in another file. izzy-ds cannot tell what that does, and Gradle refuses the kit in a parent project or a catalog when another project holds its own Roborazzi version. ` +
            `Remove it here: the install adds \`id("${KIT_ID}")\` to the plugins block of ${moduleFile} itself, and nowhere else.`,
        );
      }
      // the kit declared `apply false` at a parent project: Gradle takes it only when that project declares the Android
      // Gradle plugin too, and no other project holds a versioned Roborazzi of its own
      if (!f.requests.some((r) => r.kind === 'agp' && r.id.startsWith('com.android.'))) {
        return new AndroidInstallError(
          f.rel,
          `${base} is declared at the root of the project here, but the Android Gradle plugin is declared only in the modules: Gradle fails then, because the kit cannot see the plugin's classes. ` +
            `Remove the kit's id from ${f.rel} (the install adds it to ${moduleFile}), or declare the Android Gradle plugin \`apply false\` beside it with the same version the modules use.`,
        );
      }
      for (const other of scanned) {
        if (other.rel === f.rel) continue;
        const versioned = other.requests.find((r) => r.kind === 'roborazzi' && r.version !== null && !other.rel.endsWith('.toml'));
        if (versioned !== undefined) {
          return new AndroidInstallError(
            f.rel,
            `${base} is declared at the root of the project here, and ${other.rel}, line ${versioned.line} requests Roborazzi with a version of its own: Gradle refuses that ("already on the classpath with an unknown version"). ` +
              `Declare Roborazzi once in ${f.rel} (\`id("${ROBORAZZI_ID}") version "<the version>" apply false\`) and drop the version from ${other.rel}, or remove the kit's id from ${f.rel}.`,
          );
        }
      }
      if (hidden[0] !== undefined) return unlisted(hidden[0], `izzy-ds can't tell whether a project in it asks for Roborazzi with a version of its own, which Gradle refuses beside the kit's plugin id in ${f.rel}`);
    }
  }
  return null;
}

// `id("<kit>") apply false` as a direct statement of a top-level plugins block
function rootDeclaration(tokens: Token[], k: number): boolean {
  if (!isPluginIdContext(tokens, k)) return false;
  const blocks = blocksNamed(tokens, 'plugins').filter((b) => b.topLevel);
  return blocks.some((b) => k > b.open && k < b.close) && applyFalseAfter(tokens, k) && versionAfter(tokens, requestEnd(tokens, k), '') === null;
}

/** The build file of a project folder among the scanned files (Gradle's default names), or undefined. */
export const buildFileIn = (scanned: ScannedFile[], dir: string): ScannedFile | undefined =>
  scanned.find((f) => f.rel === join(dir, 'build.gradle.kts')) ?? scanned.find((f) => f.rel === join(dir, 'build.gradle'));

/** Whether `dir` is the folder `at`, or in it. */
export const within = (dir: string, at: string): boolean => at === '.' || dir === at || dir.startsWith(`${at}/`);

/**
 * The included projects the scan did not come to because of a gap: their build files are read by name, as Gradle does, and
 * put in `scan`. What is left is returned: each project whose folder can't be entered, with the folder that blocks. A check
 * that finds nothing in `scan` has not looked at those (review 1 of #288, finding 4).
 */
export async function readHidden(files: ProjectFiles, scan: Scan, modules: ReadonlyMap<string, string>, gaps: readonly RepoGap[]): Promise<{ module: string; gap: RepoGap }[]> {
  const hidden: { module: string; gap: RepoGap }[] = [];
  for (const [module, dir] of modules) {
    if (buildFileIn(scan.files, dir) !== undefined || !gaps.some((g) => within(dir, g.path))) continue;
    for (const name of ['build.gradle.kts', 'build.gradle']) {
      const rel = join(dir, name);
      const gap = await files.text(rel).then(() => null, (err: unknown) => readingGap(files.root, rel, err));
      if (gap !== null) {
        hidden.push({ module, gap });
        break;
      }
      const file = await scanFile(files, rel, scan.libs);
      if (file !== null) scan.files.push(file);
    }
  }
  return hidden;
}

/** The included projects (and the root project, ':') whose build file applies com.android.application. Never a guess. */
export function moduleCandidates(scanned: ScannedFile[], gradleRoot: string, modules: Map<string, string>): { dir: string; module: string; file: ScannedFile }[] {
  const out: { dir: string; module: string; file: ScannedFile }[] = [];
  for (const [module, dir] of [[':', gradleRoot] as const, ...modules]) {
    const file = buildFileIn(scanned, dir);
    if (file === undefined || !file.requests.some((r) => r.id === 'com.android.application' && !r.applyFalse)) continue;
    out.push({ dir, module, file });
  }
  return out;
}

export { findRoot, settingsIn, SETTINGS_NAMES };
