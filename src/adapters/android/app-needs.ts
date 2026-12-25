// What the app module must have itself for the kit's work to hold, read from its own files without a build, and said by
// `doctor` (the adapter's setupNotes) and by the install (its `next` lines), never as a refusal:
//   - `android:supportsRtl="true"` (issue #170). Without it Android never mirrors the app's layout, and every render
//     matrix has right-to-left configurations (buildRenderMatrix's own pseudo-locale rows, whatever the locales are).
//   - Material 3 (issue #161). Every build writes DsMaterialTheme.kt, which imports it, and the kit's plugin compiles that
//     file into every variant.
//   - A Compose the kit's test sources compile against (issue #211): compose-min.ts.
// These files can't show what a Gradle build resolves. So a `problem` is only what they decide by themselves: a manifest
// that says "false" and nothing read that says otherwise. All else is an `info` that names what was read and what it says.
import { XMLValidator } from 'fast-xml-parser';
import type { SetupNote } from '../../core/adapter.js';
import { ConfigError, type Config } from '../../core/config.js';
import { androidOptionsFrom } from './options.js';
import { COMPOSE_NEED, composeNotes, type SaidBy } from './compose-min.js';
import { accessorOf, moduleOf, parseCatalog, versionOf, type Catalog, type CatalogEntry } from './install-catalog.js';
import { composeBoms, coordsOf } from './install-gradle.js';
import { AndroidInstallError, ProjectFiles, refuseLinks, whyUnread } from './install-io.js';
import { applyFalseAfter, KIT_ID, KNOWN_PLUGIN, libsUnreadable, scanTokens, SETTINGS_NAMES, settingsMembership, type CatalogRef } from './install-project.js';
import { bindingOf, blocksNamed, closeOf, closureCalls, declarationsIn, dialectOf, endsStatement, extensionsIn, GradleScriptError, lexGradle, mentions, startsStatement, statementsOf, topStatements, type Token } from './gradle-script.js';
import { isRepoPath } from '../../core/safe-fs.js';
import { ANDROID_NS, lineOf, nsAttr, scopeOf, TOOLS_NS } from './manifest-xml.js';
import { childrenOf, RES_PARSER, startOf, tagOf, type XmlNode } from './res-xml.js';

/** The app module as the install, or the config's options, found it. */
export interface AppModule {
  module: string; // ':app'
  gradleRoot: string;
  moduleDir: string;
  moduleFile: string;
  moduleText: string;
  moduleTokens: Token[];
  variant: string; // 'debug', or '<flavours>Debug'
  libs: CatalogRef | null; // the default version catalog, when Gradle builds it from its file and that could be read
  libsUnread: string | null; // why it was not read, though the project may have one
  wired: boolean; // the kit's plugin is applied to it, so it compiles the generated Kotlin
}

const join = (a: string, b: string) => (a === '.' || a === '' ? b : `${a}/${b}`);
const problem = (message: string): SetupNote => ({ status: 'problem', message });
const info = (message: string): SetupNote => ({ status: 'info', message });
const isIdent = (t: Token | undefined, ...names: string[]): boolean => t?.kind === 'ident' && names.includes(t.text);

// ---------------------------------------------------------------------------------------------------------------------
// right-to-left

const ATTR = 'supportsRtl';

/** What one manifest sets, and how it names the attribute: its own prefix, or what an insertion must add. */
interface Declared {
  file: string;
  line: number;
  name: string; // 'android:supportsRtl', by the prefix the file binds
  value: string;
  replaces: boolean; // tools:replace names it: a different value of a lower-priority manifest is no conflict
}
interface ManifestRead {
  insert: string; // the attribute set to true, as this file must write it
  declared: Declared | null;
  unsure: string | null; // why what this manifest does to the attribute can't be told
}

function manifestSays(file: string, text: string): ManifestRead {
  const unsure = (why: string): ManifestRead => ({ insert: `android:${ATTR}="true"`, declared: null, unsure: why });
  if (XMLValidator.validate(text) !== true) return unsure(`${file} can't be read as XML`);
  const elements = (RES_PARSER.parse(text) as XmlNode[]).filter((n) => tagOf(n) !== undefined && !/^[?!#]/.test(tagOf(n)!));
  const root = elements[0];
  if (root === undefined || elements.length > 1 || tagOf(root) !== 'manifest') return unsure(`${file} is not one <manifest> element`);
  const apps = childrenOf(root, 'manifest').filter((n) => tagOf(n) === 'application');
  if (apps.length > 1) return unsure(`${file} has ${apps.length} <application> elements`);
  const rootScope = scopeOf(root, new Map());
  const app = apps[0];
  const scope = app === undefined ? rootScope : scopeOf(app, rootScope);
  const bound = [...scope].find(([, ns]) => ns === ANDROID_NS)?.[0];
  const free = scope.has('android') ? 'androidRes' : 'android';
  const insert = bound !== undefined ? `${bound}:${ATTR}="true"` : `xmlns:${free}="${ANDROID_NS}" ${free}:${ATTR}="true"`;
  if (app === undefined) return { insert, declared: null, unsure: null };

  // A merge directive this reader does not model may drop what the element says, or what another manifest does, so it
  // goes before the value. tools:replace is the one it models (developer.android.com, "Manage manifest files").
  const line = lineOf(text, startOf(app));
  const directive = (name: string) => nsAttr(file, text, app, scope, TOOLS_NS, name);
  const names = (list: string | undefined) => (list ?? '').split(',').some((n) => n.trim().replace(/^.*:/, '') === ATTR);
  const at = `${file}, line ${line}: the <application> has`;
  const value = nsAttr(file, text, app, scope, ANDROID_NS, ATTR);
  const declared = value === undefined ? null : { file, line, name: `${bound}:${ATTR}`, value, replaces: names(directive('replace')) };
  const node = directive('node');
  const other = ['remove', 'strict'].find((name) => names(directive(name)));
  const why =
    node !== undefined && node !== 'merge' ? `${at} tools:node="${node}", which changes what the merge keeps`
    : directive('selector') !== undefined ? `${at} tools:selector, which limits its merge rules to some libraries`
    : other !== undefined ? `${at} tools:${other} for ${ATTR}`
    : null;
  return { insert, declared, unsure: why };
}

// What one build file applies that izzy-ds does not model, which may set anything of the module: a plugin it does not know,
// or a script. Null when there is none.
function appliesUnknown(file: string, tokens: Token[], libs: CatalogRef | null): string | null {
  const { pluginIds, unresolved } = scanTokens(file, tokens, libs);
  const plugin = pluginIds.find((p) => !p.applyFalse && !KNOWN_PLUGIN.test(p.id));
  if (plugin !== undefined) return `${file}, line ${plugin.line} applies ${plugin.id}`;
  const alias = unresolved.find((u) => !u.applyFalse);
  if (alias !== undefined) return `${file}, line ${alias.line} applies ${alias.expr}, which izzy-ds cannot resolve`;
  const other = mentions(tokens, 'apply').find((k) => {
    const at = tokens[k + 1]?.text === '(' ? k + 2 : k + 1;
    if (tokens[at]?.text === 'false' || (tokens[k - 1]?.text === '.' && tokens[k + 1]?.text === '{')) return false; // `apply false`, and Kotlin's x.apply { }
    if (isIdent(tokens[at], 'plugin') && tokens[at + 2]?.kind === 'string') return false; // one of pluginIds
    return !(tokens[at]?.kind === 'string' && KNOWN_PLUGIN.test(tokens[at]!.value ?? ''));
  });
  return other === undefined ? null : `${file}, line ${tokens[other]!.line} applies something izzy-ds does not follow`;
}

// The first such place in the module's build file, or in that of a project it is inside, which can configure it too.
async function unmodelled(files: ProjectFiles, { module, gradleRoot, moduleFile, moduleTokens, libs }: AppModule): Promise<string | null> {
  const own = appliesUnknown(moduleFile, moduleTokens, libs);
  if (own !== null) return own;
  const parts = module.split(':').filter((p) => p !== '');
  for (const dir of parts.map((_, i) => (i === 0 ? gradleRoot : join(gradleRoot, parts.slice(0, i).join('/'))))) {
    for (const file of ['build.gradle.kts', 'build.gradle'].map((n) => join(dir, n))) {
      try {
        const text = await files.text(file);
        const above = text === null ? null : appliesUnknown(file, lexGradle(text, dialectOf(file)), libs);
        if (above !== null) return above;
      } catch (err) {
        return `${file} could not be read (${whyUnread(files, err)})`;
      }
    }
  }
  return null;
}

// Where `name` stands in a variant's name as whole words of its camel case ('staging' and 'stagingDebug' in
// 'freeStagingDebug', not 'stag'), or null. A digit goes on with its word and a run of capitals is one ('prod2', 'US' in
// 'prod2PaidUSDebug'). The first part of a variant's name is written as it is; the others start with a capital.
function wordsOf(variant: string, name: string): { from: number; to: number } | null {
  const starts = [...variant.matchAll(/^.|(?<=[a-z0-9])[A-Z]|(?<=[A-Z])[A-Z](?=[a-z])/g)].map((m) => m.index);
  for (const from of starts) {
    const to = from + name.length;
    if (to !== variant.length && !starts.includes(to)) continue;
    if (variant.slice(from, to) === (from === 0 ? name : `${name[0]!.toUpperCase()}${name.slice(1)}`)) return { from, to };
  }
  return null;
}

/**
 * The note on `android:supportsRtl`, or null when the module's manifests set it to true. Every manifest of the variant is
 * read before any decides, ranked as the manifest merger ranks them (developer.android.com, "Manage manifest files"):
 * the variant's, the build type's, the flavours', the main one. The one `problem` is a "false" that nothing read
 * contradicts; all else a build must settle.
 */
export async function rtlNote(files: ProjectFiles, app: AppModule): Promise<SetupNote | null> {
  const { module, moduleDir, moduleFile, moduleTokens, variant } = app;
  const flavors = variant.endsWith('Debug') ? variant.slice(0, -'Debug'.length) : '';
  const manifestOf = (set: string) => join(moduleDir, `src/${set}/AndroidManifest.xml`);
  const main = manifestOf('main');
  const read: string[] = [];
  let insert = `android:${ATTR}="true"`;
  let inMain = false; // the main manifest says true already, or names the attribute twice: nothing to write there
  const unsure = (why: string, look = inMain) =>
    info(
      `could not tell whether ${module} mirrors its layout right to left, which the right-to-left configurations of the rendered checks need: ${why}. ` +
        (look
          ? `Before you change a manifest, look for android:${ATTR} in the app's merged manifest (in Android Studio, the Merged Manifest tab of a manifest file).`
          : `If the app's merged manifest does not set it to true, write \`${insert}\` on the <application> of ${main}.`),
    );

  // the options take any text here, and paths are made of it below
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(variant)) return unsure(`platforms.android.options.variant ${JSON.stringify(variant)} is not a variant's name`);

  // a variant of several flavours ('freeStagingDebug'): its name does not tell how it is made up, so a folder named by whole
  // words of it may be one of its source sets: a build type where the name ends, else a flavour
  const certain = [...new Set(flavors === '' ? [variant, 'main'] : [variant, 'debug', flavors, 'main'])];
  const src = join(moduleDir, 'src');
  let maybe: { name: string; from: number; to: number }[] = [];
  let unlisted: string | null = null;
  if (/[A-Z]/.test(flavors)) {
    try {
      await refuseLinks(files.root, src); // a listing follows a link, so it is refused before it
    } catch (err) {
      return unsure(`the folders of ${src} could not be read (${whyUnread(files, err)})`);
    }
    // a link is kept: reading its manifest below refuses it, so it is a doubt and never followed (issue #209)
    try {
      maybe = (await files.entries(src)).flatMap((e) => {
        const at = e.kind === 'file' || certain.includes(e.name) ? null : wordsOf(variant, e.name);
        return at === null ? [] : [{ name: e.name, ...at }];
      });
      maybe.sort((a, b) => a.from - b.from || b.to - a.to); // the first flavour of the name ranks highest
    } catch (err) {
      unlisted = `the folders of ${src} could not be listed (${whyUnread(files, err)}), and one of them may be a source set of ${variant}`;
    }
  }
  const isType = (m: { to: number }) => m.to === variant.length;
  const types = maybe.filter(isType).map((m) => m.name);
  const single = maybe.filter((m) => !isType(m)).map((m) => m.name);
  const ranked = [variant, ...types, ...certain.slice(1, -1), ...single, 'main']; // highest first, as the merger ranks them
  const literal = (d: Declared) => (/^(true|True|TRUE)$/.test(d.value) ? true : /^(false|False|FALSE)$/.test(d.value) ? false : null);
  const said: (Declared & { certain: boolean; rank: number })[] = []; // highest rank first
  const doubts: { rank: number; why: string; unread: boolean }[] = [];
  // which folders there are is unknown, so is which manifest decides: no rank of the ones read by name is above this
  if (unlisted !== null) doubts.push({ rank: -1, why: unlisted, unread: true });
  for (const [rank, set] of ranked.entries()) {
    const file = manifestOf(set);
    let text: string | null;
    try {
      text = await files.text(file);
    } catch (err) {
      doubts.push({ rank, why: `${file}${certain.includes(set) ? '' : `, which may be a source set of ${variant},`} could not be read (${whyUnread(files, err)})`, unread: true });
      continue;
    }
    if (text === null) continue;
    read.push(file);
    let says: ManifestRead;
    try {
      says = manifestSays(file, text);
    } catch (err) {
      if (!(err instanceof AndroidInstallError)) throw err;
      if (set === 'main') inMain = true;
      doubts.push({ rank, why: err.message.split('. ')[0]!, unread: false }); // two names for one attribute, which XML does not allow (nsAttr)
      continue;
    }
    if (set === 'main') {
      insert = says.insert;
      inMain = says.declared !== null && literal(says.declared) === true;
    }
    if (says.unsure !== null) doubts.push({ rank, why: says.unsure, unread: false });
    if (says.declared !== null) said.push({ ...says.declared, certain: certain.includes(set), rank });
  }
  // what ranks below a manifest that decides can only agree with it, or fail the build: it is no doubt
  const decides = said.find((d) => d.certain && literal(d) !== null)?.rank ?? Infinity;
  const open = doubts.filter((d) => d.rank <= decides).sort((a, b) => a.rank - b.rank);
  if (open.length > 0) return unsure(open.map((d) => d.why).join('; '), inMain || open.some((d) => d.unread));
  const moved = [...mentions(moduleTokens, 'manifest'), ...mentions(moduleTokens, 'setRoot')].sort((a, b) => a - b)[0];
  if (moved !== undefined) return unsure(`${moduleFile}, line ${moduleTokens[moved]!.line} sets where a manifest is, which izzy-ds does not follow`);
  if (read.length === 0) return unsure(`izzy-ds looked for the module's own manifest at ${main}, and there is none`);

  const sets = (d: Declared) => `${d.file}, line ${d.line} sets ${d.name}="${d.value}"`;
  const top = said[0];
  if (top === undefined) return unsure(`no manifest izzy-ds read for ${variant} (${read.join(', ')}) sets ${insert.split(' ').at(-1)!.split('=')[0]}, and a library's manifest, which only a build merges in, may`);
  const unresolved = said.find((d) => literal(d) === null);
  if (unresolved !== undefined) return unsure(`${sets(unresolved)}, whose value only a build resolves`);
  if (said.some((d) => literal(d) !== literal(top))) {
    if (top.certain && top.replaces && literal(top) === true) return null;
    const each = read.map((file) => said.filter((d) => d.file === file).map(sets)[0] ?? `${file} does not set it`);
    return unsure(`${each.join('; ')}; ${said.map((d) => d.file).join(' and ')} disagree, and only a build tells what they merge to`, true);
  }
  const deciding = said.find((d) => d.certain);
  if (deciding === undefined) return unsure(`${said.map(sets).join(' and ')}, which may be a flavour of ${variant}: izzy-ds cannot tell the flavours of a combined variant apart`);
  if (literal(deciding) === true) return null;
  const hidden = await unmodelled(files, app);
  if (hidden !== null) return unsure(`${sets(deciding)}, but ${hidden}, which may name another manifest; izzy-ds read ${read.join(', ')}`);
  return problem(
    `${deciding.file}, line ${deciding.line}: its <application> sets ${deciding.name}="${deciding.value}", so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. ` +
      `Write \`${deciding.name}="true"\` there.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// the kit's plugin

// Where the module applies the kit: `sure` for a request in its plugins block, by the id or by an alias the catalog
// resolves, or a top-level statement that applies the id written out (`pluginManager.apply("…")`, `plugins.apply("…")`,
// `apply(plugin = "…")`, `apply { plugin("…") }`); else the line of such a call anywhere else, which may never run, or
// whose argument only begins with the id.
function kitApplied(file: string, tokens: Token[], libs: CatalogRef | null): { sure: boolean; elsewhere: number | null } {
  if (scanTokens(file, tokens, libs).kit.some(({ k }) => inPlugins(tokens, k) && !applyFalseAfter(tokens, k))) return { sure: true, elsewhere: null };
  const own = (k: number) => (tokens[k - 1]?.text !== '.' ? k : isIdent(tokens[k - 2], 'project') && tokens[k - 3]?.text !== '.' ? k - 2 : null); // `x` or `project.x`: another project's is not ours
  const tops = topStatements(tokens);
  let elsewhere: number | null = null;
  for (const [id, t] of tokens.entries()) {
    if (t.kind !== 'string' || t.value !== KIT_ID) continue;
    const paren = tokens[id - 1]?.text === '(';
    const named = isIdent(tokens[id - 2], 'plugin') && ['=', ':'].includes(tokens[id - 1]!.text); // apply(plugin = "…")
    const callee = named ? id - 2 : paren ? id - 2 : id - 1;
    let start: number | null = null; // the first token of the whole call
    let direct = true;
    if (named) {
      let apply = callee - 1;
      while (apply > 0 && !isIdent(tokens[apply], 'apply') && !startsStatement(tokens, apply)) apply--; // past its other arguments
      if (isIdent(tokens[apply], 'apply')) start = own(apply);
    } else if (isIdent(tokens[callee], 'apply') && tokens[callee - 1]?.text === '.' && isIdent(tokens[callee - 2], 'pluginManager', 'plugins')) start = own(callee - 2);
    else if (isIdent(tokens[callee], 'plugin') && tokens[callee - 1]?.text !== '.') {
      const top = tops.find(([a, b]) => a < callee && callee < b);
      const apply = top === undefined ? -1 : tokens.findIndex((x, k) => k >= top[0] && isIdent(x, 'apply'));
      const block = tokens[apply + 1]?.text === '{';
      start = block ? own(apply) : callee;
      direct = block && statementsOf(tokens, { open: apply + 1, close: closeOf(tokens, apply + 1) }).some(([a]) => a === callee);
    }
    if (start === null) continue;
    const whole = [')', ','].includes(tokens[id + 1]?.text ?? '') || endsStatement(tokens, id); // nothing is made of the id
    if (whole && direct && tops.some(([a]) => a === start)) return { sure: true, elsewhere: null };
    elsewhere ??= t.line;
  }
  return { sure: false, elsewhere };
}
const inPlugins = (tokens: Token[], k: number): boolean => blocksNamed(tokens, 'plugins').some((b) => b.topLevel && k > b.open && k < b.close);

/**
 * The note on the kit's plugin, where the module is not sure to apply it and may: it does so where izzy-ds does not
 * follow it, or its plugins block has aliases that could not be resolved.
 * The two notes below are then not made, and this one says so.
 */
function kitNote({ module, moduleFile, moduleTokens, libs, libsUnread, wired }: AppModule): SetupNote | null {
  if (wired) return null;
  const why: string[] = [];
  const { elsewhere } = kitApplied(moduleFile, moduleTokens, libs);
  if (elsewhere !== null) why.push(`${moduleFile}, line ${elsewhere} applies it in a way izzy-ds does not follow (outside the plugins block, only a top-level statement with the id written out is sure to apply it)`);
  const open = scanTokens(moduleFile, moduleTokens, libs).unresolved.filter((u) => !u.applyFalse && inPlugins(moduleTokens, u.k));
  for (const catalog of new Set(open.map((u) => u.expr.split('.')[0]!))) {
    const of = open.filter((u) => u.expr.split('.')[0] === catalog);
    const reason =
      catalog !== 'libs' && /^\w+$/.test(catalog) ? `of the version catalog ${catalog}, and izzy-ds reads only the default one, by the name libs`
      : catalog === 'libs' && libsUnread !== null ? `and ${libsUnread}`
      : 'which izzy-ds cannot resolve';
    why.push(`${moduleFile} applies ${of.map((u) => `${u.expr} (line ${u.line})`).join(', ')}, ${reason}`);
  }
  if (why.length === 0) return null;
  const line = dialectOf(moduleFile) === 'groovy' ? `id '${KIT_ID}'` : `id("${KIT_ID}")`;
  return info(
    `could not tell whether ${module} applies the kit's plugin (${KIT_ID}), so izzy-ds did not check it for Material 3 (${M3}) or for the Compose the kit needs (${COMPOSE_NEED}): ` +
      `${why.join('; ')}. If it does, apply it by \`${line}\` in the plugins block, as the install does, and run doctor again.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Material 3

const M3 = 'androidx.compose.material3:material3';
// Material 3 written out, its version written, read from a variable, or left to a BOM. A fourth part or an `@` asks for
// one artifact, which may be no library at all (docs.gradle.org, "Declaring dependencies": `org:foo:1.0:classifier@ext`).
const M3_TEXT = /^["']+androidx\.compose\.material3:material3(?::(?:\$\{[^}]*\}|[^:@"'])*)?["']+$/;
const M3_ARTIFACT = /^["']+androidx\.compose\.material3:material3[:@]/;
// a test's configuration: `testImplementation`, `androidTestFreeImplementation`, and not a flavour named `testing`
const TESTS = /^(test|androidTest|screenshotTest|testFixtures)(?=[A-Z])/;

type Has = 'library' | 'artifact' | null;

// Whether one argument of a configuration is Material 3 itself: its coordinates, or an alias or bundle of the catalog.
function hasM3(x: Token[], libs: Catalog | null): Has {
  if (x.length === 1 && x[0]!.kind === 'string') return M3_TEXT.test(x[0]!.text) ? 'library' : M3_ARTIFACT.test(x[0]!.text) ? 'artifact' : null;
  if (libs !== null && isIdent(x[0], 'libs') && isIdent(x[2], 'bundles')) {
    const accessor = x.slice(4).map((t) => t.text).join('');
    const bundle = [...(libs.tables.bundles?.entries() ?? [])].find(([key]) => accessorOf(key) === accessor)?.[1].value;
    const keys = (Array.isArray(bundle) ? bundle : []).map((key) => accessorOf(String(key)));
    return [...(libs.tables.libraries?.entries() ?? [])].some(([key, entry]) => keys.includes(accessorOf(key)) && moduleOf(entry) === M3) ? 'library' : null;
  }
  return coordsOf(x, libs)?.module === M3 ? 'library' : null;
}

// `group = "g", name = "n"` (Kotlin) or `group: 'g', name: 'n'` (Groovy), with nothing but a version beside them.
function hasM3ByName(args: Token[][]): Has {
  const key = (x: Token[]) => (x[0]?.kind === 'ident' && (x[1]?.text === '=' || x[1]?.text === ':') ? x[0].text : null);
  const value = (name: string) => args.find((x) => key(x) === name && x.length === 3)?.[2]!.value;
  if (`${value('group')}:${value('name')}` !== M3) return null;
  return args.every((x) => ['group', 'name', 'version'].includes(key(x) ?? '')) ? 'library' : 'artifact';
}

/**
 * Where the module's own dependencies block names Material 3: on implementation or api, or on a configuration the build file
 * itself says one of them extends (one step), or elsewhere, in words.
 */
function m3In({ moduleTokens, libs }: AppModule): { direct: boolean; elsewhere: string[] } {
  let direct = false;
  const elsewhere: string[] = [];
  const reaches = new Set(extensionsIn(moduleTokens).filter((e) => e.of === 'implementation' || e.of === 'api').map((e) => e.from));
  for (const declaration of declarationsIn(moduleTokens)) {
    const { on, args, line, tokens } = declaration;
    const reached = on === 'implementation' || on === 'api' || (reaches.has(on) && (tokens[0]!.text !== on || bindingOf(moduleTokens, on) !== 'other')); // a variable may be another one
    if (!reached && TESTS.test(on)) continue;
    const found = [hasM3ByName(args), ...args.map((x) => hasM3(x, libs?.catalog ?? null))].filter((h) => h !== null);
    if (found.length === 0) continue;
    if (!found.includes('library') || closureCalls(declaration, 'artifact')) elsewhere.push(`line ${line} asks for one artifact of it, which may not be the library`);
    else if (reached) direct = true;
    else elsewhere.push(`it is on ${on} (line ${line})`);
  }
  return { direct, elsewhere };
}

// Whether the catalog says where this library's version comes from: a version of its own, or a `[versions]` entry that is there.
function versioned(libs: Catalog, entry: CatalogEntry): boolean {
  if (versionOf(libs, entry).text !== null) return true;
  const version = typeof entry.value === 'object' && !Array.isArray(entry.value) ? entry.value.version : undefined;
  if (typeof version !== 'object' || Array.isArray(version)) return false;
  return typeof version.ref !== 'string' || libs.tables.versions?.get(version.ref) !== undefined;
}

/** The note on Material 3, or null when the module declares it itself or does not compile the generated file. */
export function material3Note(app: AppModule): SetupNote | null {
  const { module, moduleFile, moduleText, moduleTokens, libsUnread } = app;
  if (!app.wired) return null;
  const { direct, elsewhere } = m3In(app);
  if (direct) return null;
  const libs = app.libs?.catalog ?? null;
  const bom = composeBoms({ tokens: moduleTokens, text: moduleText, libs }).boms.length > 0;
  const alias = libs === null ? undefined : [...(libs.tables.libraries?.entries() ?? [])].find(([, entry]) => moduleOf(entry) === M3 && (bom || versioned(libs, entry)))?.[0];
  const groovy = dialectOf(moduleFile) === 'groovy';
  const q = groovy ? "'" : '"';
  const argument = alias !== undefined ? `libs.${accessorOf(alias)}` : `${q}${M3}${bom ? '' : ':<version>'}${q}`;
  const line = groovy ? `implementation ${argument}` : `implementation(${argument})`;
  const read = `${moduleFile}${app.libs === null ? '' : ` and ${app.libs.file}`}`;
  return info(
    `could not tell whether ${module} has Material 3 (${M3}), which the generated DsMaterialTheme.kt imports and the kit compiles into every variant: ` +
      `izzy-ds read ${read}, and found no direct declaration of it on implementation or api${elsewhere.map((e) => `; ${e}`).join('')}${libsUnread === null ? '' : `; ${libsUnread}`}. A dependency, a plugin or another build file may bring it in, which only a build tells. ` +
      `If the app does not compile without it, add \`${line}\` to the dependencies block of ${moduleFile}.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------

/** The notes, in the order they are printed. One that can't be made says so: it costs neither another nor an install. */
export async function appNeeds(files: ProjectFiles, app: AppModule, by: SaidBy): Promise<SetupNote[]> {
  const out: SetupNote[] = [];
  for (const [what, make] of [
    [`mirrors its layout right to left (android:${ATTR})`, () => rtlNote(files, app)],
    [`applies the kit's plugin (${KIT_ID})`, () => kitNote(app)],
    [`has Material 3 (${M3})`, () => material3Note(app)],
    [`has the Compose the kit needs (${COMPOSE_NEED})`, () => composeNotes(files, app, by)],
  ] as const) {
    try {
      const said = await make();
      if (said !== null) out.push(...(Array.isArray(said) ? said : [said]));
    } catch (err) {
      out.push(info(`could not tell whether ${app.module} ${what}: ${whyUnread(files, err)}.`));
    }
  }
  return out;
}

// The one of `names` that `dir` holds, with its text; or why there is not exactly one that can be read. Every candidate is
// read by its own path, which refuses a link on the way: the folder is never listed.
async function oneOf(files: ProjectFiles, dir: string, names: readonly string[]): Promise<{ file: string; text: string } | string> {
  const found: { file: string; text: string }[] = [];
  for (const file of names.map((n) => join(dir, n))) {
    try {
      const text = await files.text(file);
      if (text !== null) found.push({ file, text });
    } catch (err) {
      return `${file} could not be read (${whyUnread(files, err)})`;
    }
  }
  return found.length === 1 ? found[0]! : `${dir} holds ${found.length === 0 ? `no ${names.join(' or ')}` : `both ${names.join(' and ')}`}`;
}

// The module the config's options name, or why its files can't be read for certain. It reads the settings, the module's
// build file and the default catalog, and no other Gradle file.
async function moduleOfConfig(files: ProjectFiles, options: { gradleRoot: string; module: string; variant: string }): Promise<AppModule | string> {
  const { gradleRoot, module, variant } = options;
  const lex = (file: string, text: string): Token[] | string => {
    try {
      return lexGradle(text, dialectOf(file));
    } catch (err) {
      if (err instanceof GradleScriptError) return `${file}, ${err.message}`;
      throw err;
    }
  };
  const settings = await oneOf(files, gradleRoot, SETTINGS_NAMES);
  if (typeof settings === 'string') return settings;
  const settingsTokens = lex(settings.file, settings.text);
  if (typeof settingsTokens === 'string') return settingsTokens;
  const membership = settingsMembership(settings.file, settingsTokens, gradleRoot);
  if (membership.modules !== null && !membership.modules.has(module)) return `${settings.file} does not include ${module} (platforms.android.options.module)`;
  const parts = module.split(':').filter((p) => p !== '');
  const named = parts.some((_, i) => membership.named.has(`:${parts.slice(0, i + 1).join(':')}`));
  if (membership.unread !== null && (membership.movesAny !== null || named)) return membership.unread;
  const moduleDir = join(gradleRoot, parts.join('/'));
  if (moduleDir !== '.' && !isRepoPath(moduleDir)) return `${moduleDir} is not a folder of the repository (platforms.android.options.module)`;
  const build = await oneOf(files, moduleDir, ['build.gradle.kts', 'build.gradle']);
  if (typeof build === 'string') return build;
  const moduleTokens = lex(build.file, build.text);
  if (typeof moduleTokens === 'string') return moduleTokens;

  const libsFile = join(gradleRoot, 'gradle/libs.versions.toml');
  let libsUnread = libsUnreadable(settings.file, settingsTokens);
  let libs: CatalogRef | null = null;
  if (libsUnread === null) {
    try {
      const text = await files.text(libsFile);
      if (text !== null) libs = { file: libsFile, catalog: parseCatalog(text) };
    } catch (err) {
      libsUnread = `${libsFile} could not be read (${whyUnread(files, err)})`;
    }
  }
  const wired = kitApplied(build.file, moduleTokens, libs).sure;
  return { module, gradleRoot, moduleDir, moduleFile: build.file, moduleText: build.text, moduleTokens, variant, libs, libsUnread, wired };
}

/** The adapter's setupNotes: the notes on the module the config names. Reads files only. */
export async function androidSetupNotes(root: string, config: Config): Promise<SetupNote[]> {
  let options;
  try {
    options = androidOptionsFrom(config);
  } catch (err) {
    if (err instanceof ConfigError) return []; // the check reports the options it can't use, by field
    throw err;
  }
  const files = new ProjectFiles(root, new Map());
  const app = await moduleOfConfig(files, options);
  if (typeof app !== 'string') return appNeeds(files, app, 'doctor');
  return [info(`could not tell whether ${options.module} mirrors its layout right to left (android:${ATTR}), has Material 3 (${M3}) or has the Compose the kit needs (${COMPOSE_NEED}): ${app}.`)];
}
