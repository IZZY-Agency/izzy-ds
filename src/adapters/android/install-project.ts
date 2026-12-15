// Reading an Android project for the install (Plan 6 Task 11): the Gradle root, the one module, its variant, and what the
// project's Gradle files request that decides whether the kit can be installed (the Android Gradle plugin and Roborazzi
// versions, the kit's own id). Every Gradle file is read through the lexer, so a comment or a string is never code; what
// can't be read for certain is a refusal when the install must edit it, and a `next` line when it is only checked.
// Never guesses which module, variant or namespace: when there is not exactly one answer it refuses and names the option.
import path from 'node:path';
import type { Config } from '../../core/config.js';
import { androidOptionsFrom } from './options.js';
import { AndroidInstallError, refuseLinks, type ProjectFiles } from './install-io.js';
import { accessorOf, moduleOf, parseCatalog, pluginIdOf, versionOf, type Catalog } from './install-catalog.js';
import { blocksNamed, dialectOf, GradleScriptError, lexGradle, mentions, startsStatement, type Token } from './gradle-script.js';

export const KIT_ID = 'agency.izzy.ds.android';
export const KIT_DIR_REL = '.izzy-ds/android';
const ROBORAZZI_ID = 'io.github.takahirom.roborazzi';
const ROBORAZZI_PLUGIN_MODULE = 'io.github.takahirom.roborazzi:roborazzi-gradle-plugin';
const AGP_MODULE = 'com.android.tools.build:gradle';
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
  version: Ver | null; // null: asked for without a version
  applyFalse: boolean;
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
  unresolvedAlias: boolean;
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

async function settingsIn(files: ProjectFiles, dir: string): Promise<string | null> {
  const names = (await files.list(dir)).filter((e) => !e.dir && SETTINGS_NAMES.includes(e.name)).map((e) => e.name);
  if (names.length === 2) {
    throw new AndroidInstallError(join(dir, 'settings.gradle'), `${join(dir, 'settings.gradle')} and ${join(dir, 'settings.gradle.kts')} are both there: Gradle reads only one, and izzy-ds will not guess which. Remove the one that is not used.`);
  }
  return names[0] === undefined ? null : join(dir, names[0]);
}

async function findRoot(files: ProjectFiles, config: Config): Promise<string> {
  const raw = rawOptions(config);
  if (Object.hasOwn(raw, 'gradleRoot')) {
    const dir = androidOptionsFrom(config).gradleRoot;
    if (dir !== '.') await refuseLinks(files.root, dir);
    return dir;
  }
  let level = ['.'];
  for (let depth = 0; depth <= 2 && level.length > 0; depth++) {
    const found: string[] = [];
    const next: string[] = [];
    for (const dir of level) {
      if ((await settingsIn(files, dir)) !== null) found.push(dir);
      for (const e of await files.list(dir)) if (e.dir && !SKIP_DIRS.has(e.name)) next.push(join(dir, e.name));
    }
    if (found.length === 1) return found[0]!;
    if (found.length > 1) {
      throw new AndroidInstallError(found[0]!, `Gradle settings files are in ${found.join(' and ')}: izzy-ds will not guess which is the project. Set platforms.android.options.gradleRoot in .izzy-ds/config.json to the one to install into.`);
    }
    level = next;
  }
  throw new AndroidInstallError('.', 'no settings.gradle(.kts) is in the repository root or two levels below it. Set platforms.android.options.gradleRoot in .izzy-ds/config.json to the folder that holds it.');
}

async function walk(files: ProjectFiles, dir: string, depth: number, out: string[]): Promise<void> {
  for (const e of await files.list(dir)) {
    if (out.length > MAX_FILES) return;
    if (e.dir) {
      if (!SKIP_DIRS.has(e.name) && depth < 10) await walk(files, join(dir, e.name), depth + 1, out);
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

function versionAfter(tokens: Token[], k: number, file: string): Ver | null {
  let j = k + 1;
  if (tokens[k - 1]?.text === '(' && tokens[j]?.text === ')') j++;
  const t = tokens[j];
  if (t === undefined || t.kind !== 'ident' || t.text !== 'version' || (t.line > tokens[k]!.endLine && startsStatement(tokens, j))) return null;
  j++;
  if (tokens[j]?.text === '(') j++;
  const v = tokens[j];
  if (v?.kind === 'string' && v.value !== null && v.value !== undefined) return { text: v.value, unreadable: false, file, line: v.line };
  return { text: null, unreadable: true, file, line: (v ?? t).line };
}

function applyFalseAfter(tokens: Token[], k: number): boolean {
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

interface CatalogRef {
  file: string;
  catalog: Catalog;
}

function scanTokens(rel: string, tokens: Token[], libs: CatalogRef | null): Pick<ScannedFile, 'requests' | 'kit' | 'unresolvedAlias'> {
  const requests: Request[] = [];
  const kit: KitMention[] = [];
  let unresolvedAlias = false;
  tokens.forEach((t, k) => {
    if (t.kind === 'string') {
      const v = t.value;
      if (v === null || v === undefined) {
        if (t.text.includes(KIT_ID)) kit.push({ file: rel, line: t.line, k });
        return;
      }
      if (v === KIT_ID) kit.push({ file: rel, line: t.line, k });
      if (isPluginIdContext(tokens, k)) {
        const kind = kindOf(v);
        if (kind !== null) requests.push({ kind, id: v, file: rel, line: t.line, version: versionAfter(tokens, k, rel), applyFalse: applyFalseAfter(tokens, k) });
      }
      const agp = /^com\.android\.tools\.build:gradle:([^:]+)$/.exec(v);
      if (agp !== null) requests.push({ kind: 'agp', id: AGP_MODULE, file: rel, line: t.line, version: { text: agp[1]!, unreadable: false, file: rel, line: t.line }, applyFalse: false });
      const robo = /^io\.github\.takahirom\.roborazzi:roborazzi-gradle-plugin:([^:]+)$/.exec(v);
      if (robo !== null) requests.push({ kind: 'roborazzi', id: ROBORAZZI_PLUGIN_MODULE, file: rel, line: t.line, version: { text: robo[1]!, unreadable: false, file: rel, line: t.line }, applyFalse: false });
      return;
    }
    if (t.kind !== 'ident' || t.text !== 'alias' || tokens[k + 1]?.text !== '(' || (k > 0 && tokens[k - 1]!.text === '.')) return;
    const parts: string[] = [];
    let j = k + 2;
    while (tokens[j]?.kind === 'ident') {
      parts.push(tokens[j]!.text);
      j++;
      if (tokens[j]?.text === '.') j++;
      else break;
    }
    const entry =
      libs !== null && parts[0] === 'libs' && parts[1] === 'plugins' && tokens[j]?.text === ')'
        ? [...(libs.catalog.tables.plugins?.entries() ?? [])].find(([key]) => accessorOf(key) === parts.slice(2).join('.'))
        : undefined;
    if (entry === undefined) {
      unresolvedAlias = true;
      return;
    }
    const id = pluginIdOf(entry[1]);
    if (id === KIT_ID) kit.push({ file: rel, line: t.line, k });
    const kind = id === null ? null : kindOf(id);
    if (id !== null && kind !== null) {
      const v = versionOf(libs!.catalog, entry[1]);
      const hasVersion = v.text !== null || v.unreadable;
      requests.push({ kind, id, file: rel, line: t.line, version: hasVersion ? { ...v, file: libs!.file } : null, applyFalse: applyFalseAfter(tokens, k) });
    }
  });
  return { requests, kit, unresolvedAlias };
}

function scanCatalog(rel: string, text: string, catalog: Catalog): Pick<ScannedFile, 'requests' | 'kit'> {
  const requests: Request[] = [];
  const kit: KitMention[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, i) => {
    const code = line.replace(/#.*$/, '');
    if (code.includes(KIT_ID)) kit.push({ file: rel, line: i + 1, k: -1 });
  });
  for (const [, entry] of catalog.tables.libraries ?? []) {
    const m = moduleOf(entry);
    const kind = m === AGP_MODULE ? 'agp' : m === ROBORAZZI_PLUGIN_MODULE ? 'roborazzi' : null;
    if (kind === null || m === null) continue;
    const v = versionOf(catalog, entry);
    requests.push({ kind, id: m, file: rel, line: entry.line, version: v.text !== null || v.unreadable ? { ...v, file: rel } : null, applyFalse: false });
  }
  return { requests, kit };
}

export async function scanProject(files: ProjectFiles, gradleRoot: string, settingsTokens: Token[]): Promise<ScannedFile[]> {
  const list: string[] = [];
  await walk(files, gradleRoot, 0, list);
  for (const p of files.plannedUnder(gradleRoot)) if (/\.gradle(\.kts)?$|\.versions\.toml$/.test(p) && !list.includes(p)) list.push(p);
  if (list.length > MAX_FILES) {
    throw new AndroidInstallError(gradleRoot, `${gradleRoot} holds more than ${MAX_FILES} Gradle files: izzy-ds does not check a project that large. Set platforms.android.options.gradleRoot to a smaller folder, or install by hand.`);
  }
  list.sort();
  const libsFile = join(gradleRoot, 'gradle/libs.versions.toml');
  const trusted = mentions(settingsTokens, 'versionCatalogs').length === 0;
  const libsText = await files.text(libsFile);
  const libs: CatalogRef | null = trusted && libsText !== null ? { file: libsFile, catalog: parseCatalog(libsText) } : null;
  const out: ScannedFile[] = [];
  for (const rel of list) {
    const text = await files.text(rel);
    if (text === null) continue;
    if (rel.endsWith('.toml')) {
      const catalog = rel === libsFile && libs !== null ? libs.catalog : parseCatalog(text);
      out.push({ rel, text, tokens: null, lexError: null, unresolvedAlias: false, ...scanCatalog(rel, text, catalog) });
      continue;
    }
    try {
      const tokens = lexGradle(text, dialectOf(rel));
      out.push({ rel, text, tokens, lexError: null, ...scanTokens(rel, tokens, libs) });
    } catch (err) {
      if (!(err instanceof GradleScriptError)) throw err;
      out.push({ rel, text, tokens: null, lexError: err.message, requests: [], kit: text.includes(KIT_ID) ? [{ file: rel, line: 1, k: -1 }] : [], unresolvedAlias: false });
    }
  }
  return out;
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

/** The version checks of the three conditions: refusals for what is too old, `next` lines for what can't be read. */
export function versionProblems(scanned: ScannedFile[], roborazziMin: string): { refuse: AndroidInstallError | null; next: string[] } {
  const next: string[] = [];
  const min = parseVersion(roborazziMin)!;
  for (const f of scanned) {
    if (f.lexError !== null) {
      next.push(`${f.rel}: izzy-ds could not read this file (${f.lexError}), so it did not check it for an Android Gradle plugin older than ${AGP_MIN} or a Roborazzi older than ${roborazziMin}. Check both there: the kit needs ${AGP_MIN} or a later 9.x, and Roborazzi ${roborazziMin} or later.`);
    }
    for (const r of f.requests) {
      const what = r.kind === 'agp' ? 'the Android Gradle plugin' : 'Roborazzi';
      const need = r.kind === 'agp' ? `${AGP_MIN} or a later 9.x` : `${roborazziMin} or later`;
      if (r.version === null) continue;
      const where = `${r.version.file}, line ${r.version.line}`;
      const v = r.version.text === null ? null : parseVersion(r.version.text);
      if (r.version.unreadable || v === null) {
        next.push(`${where}: the version of ${what} (${r.id}) can't be read as one plain version${r.version.text === null ? '' : ` (${r.version.text})`}. Check that it is ${need}: the kit does not work with an older one.`);
        continue;
      }
      const ok = r.kind === 'agp' ? v[0] === 9 && atLeast(v, [9, 2, 0]) : atLeast(v, min);
      if (!ok) {
        return {
          refuse: new AndroidInstallError(
            r.version.file,
            `${where}: ${what} ${r.version.text} (requested in ${r.file}, line ${r.line}) is not one the kit works with: it needs ${need}. ` +
              `Change the version to ${r.kind === 'agp' ? AGP_MIN : roborazziMin}${r.kind === 'agp' ? ' (or a later 9.x)' : ' or later'} in ${r.version.file}, check that the project still builds, and run the install again.`,
          ),
          next,
        };
      }
    }
  }
  return { refuse: null, next };
}

/** The shapes Gradle refuses with the kit declared outside the module (the K01 table of the kit's review), and any other mention. */
export function kitMentionProblem(scanned: ScannedFile[], moduleFile: string, moduleDir: string, gradleRoot: string, moduleOwn: { k: number | null }): AndroidInstallError | null {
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
    }
  }
  return null;
}

// `id("<kit>") apply false` as a direct statement of a top-level plugins block
function rootDeclaration(tokens: Token[], k: number): boolean {
  if (!isPluginIdContext(tokens, k)) return false;
  const blocks = blocksNamed(tokens, 'plugins').filter((b) => b.topLevel);
  return blocks.some((b) => k > b.open && k < b.close) && applyFalseAfter(tokens, k) && versionAfter(tokens, k, '') === null;
}

/** Which module, by option or by what the project's build files apply. Never a guess. */
export function moduleCandidates(scanned: ScannedFile[], gradleRoot: string): { dir: string; module: string }[] {
  const out: { dir: string; module: string }[] = [];
  for (const f of scanned) {
    if (!/(^|\/)build\.gradle(\.kts)?$/.test(f.rel)) continue;
    if (!f.requests.some((r) => r.id === 'com.android.application' && !r.applyFalse)) continue;
    const dir = path.posix.dirname(f.rel);
    const relative = dir === gradleRoot ? '' : dir.slice(gradleRoot === '.' ? 0 : gradleRoot.length + 1);
    out.push({ dir, module: relative === '' ? ':' : `:${relative.split('/').join(':')}` });
  }
  return out;
}

export { findRoot, settingsIn, SETTINGS_NAMES };
