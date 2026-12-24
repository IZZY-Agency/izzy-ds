// What the app module must have itself for the kit's work to hold, read from its own files without a build, and said by
// `doctor` (the adapter's setupNotes) and by the install (its `next` lines), never as a refusal:
//   - `android:supportsRtl="true"` (issue #170). Without it Android never mirrors the app's layout, and every render
//     matrix has right-to-left configurations (buildRenderMatrix's own pseudo-locale rows, whatever the locales are).
//   - Material 3 on `implementation` or `api` (issue #161). Every build writes DsMaterialTheme.kt, which imports it, and
//     the kit's plugin compiles that file into every variant.
// A `problem` is what these files show. Where something in them can hide the answer (a convention plugin, a placeholder,
// a project dependency), the note is an `info` that names it: a build would tell, and none is run here.
import { XMLValidator } from 'fast-xml-parser';
import type { SetupNote } from '../../core/adapter.js';
import { ConfigError, type Config } from '../../core/config.js';
import { androidOptionsFrom } from './options.js';
import { accessorOf, moduleOf, type Catalog } from './install-catalog.js';
import { composeBoms, coordsOf } from './install-gradle.js';
import { AndroidInstallError, ProjectFiles } from './install-io.js';
import { KNOWN_PLUGIN, libsUnreadable, scanProject, scanTokens, settingsIn, settingsMembership, type Scan } from './install-project.js';
import { blocksNamed, closeOf, dialectOf, GradleScriptError, lexGradle, mentions, startsStatement, statementsOf, type Token } from './gradle-script.js';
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
  settingsFile: string;
  settingsTokens: Token[];
  scan: Scan;
}

const join = (a: string, b: string) => (a === '.' || a === '' ? b : `${a}/${b}`);
const problem = (message: string): SetupNote => ({ status: 'problem', message });
const info = (message: string): SetupNote => ({ status: 'info', message });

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

  // The merge directives come first: one this reader does not model may drop what the element says, or what another
  // manifest does. tools:replace is the one it models (developer.android.com, "Manage manifest files").
  const line = lineOf(text, startOf(app));
  const directive = (name: string) => nsAttr(file, text, app, scope, TOOLS_NS, name);
  const names = (list: string | undefined) => (list ?? '').split(',').some((n) => n.trim().replace(/^.*:/, '') === ATTR);
  const at = `${file}, line ${line}: the <application> has`;
  const node = directive('node');
  if (node !== undefined && node !== 'merge') return { insert, declared: null, unsure: `${at} tools:node="${node}", which changes what the merge keeps` };
  if (directive('selector') !== undefined) return { insert, declared: null, unsure: `${at} tools:selector, which limits its merge rules to some libraries` };
  for (const name of ['remove', 'strict']) if (names(directive(name))) return { insert, declared: null, unsure: `${at} tools:${name} for ${ATTR}` };
  const value = nsAttr(file, text, app, scope, ANDROID_NS, ATTR);
  return { insert, declared: value === undefined ? null : { file, line, name: `${bound}:${ATTR}`, value, replaces: names(directive('replace')) }, unsure: null };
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
  const unsure = (why: string) =>
    info(`could not tell whether ${module} mirrors its layout right to left, which the right-to-left configurations of the rendered checks need: ${why}. If the app's merged manifest does not set it to true, write \`${insert}\` on the <application> of ${main}.`);

  // a variant of several flavours ('freeStagingDebug'): its name does not tell its flavours, so a folder whose name is in
  // it may be one, ranked between the build type's and the main one in an order only the build file gives
  const certain = [...new Set(flavors === '' ? [variant, 'main'] : [variant, 'debug', flavors, 'main'])];
  const maybe = /[A-Z]/.test(flavors)
    ? (await files.list(join(moduleDir, 'src'))).filter((e) => e.dir && !certain.includes(e.name) && flavors.toLowerCase().includes(e.name.toLowerCase())).map((e) => e.name)
    : [];
  const said: (Declared & { certain: boolean })[] = []; // highest rank first
  const doubts: string[] = [];
  for (const set of [...certain.slice(0, -1), ...maybe, 'main']) {
    const file = manifestOf(set);
    let text: string | null;
    try {
      text = await files.text(file);
    } catch (err) {
      if (!(err instanceof AndroidInstallError)) throw err;
      doubts.push(`${file} was not read for certain (${err.message.split(': ')[0]})`);
      continue;
    }
    if (text === null) continue;
    read.push(file);
    const says = manifestSays(file, text);
    if (set === 'main') insert = says.insert;
    if (says.unsure !== null) doubts.push(says.unsure);
    if (says.declared !== null) said.push({ ...says.declared, certain: !maybe.includes(set) });
  }
  if (doubts.length > 0) return unsure(doubts.join('; '));
  const moved = [...mentions(moduleTokens, 'manifest'), ...mentions(moduleTokens, 'setRoot')].sort((a, b) => a - b)[0];
  if (moved !== undefined) return unsure(`${moduleFile}, line ${moduleTokens[moved]!.line} sets where a manifest is, which izzy-ds does not follow`);
  if (read.length === 0) return unsure(`izzy-ds looked for the module's own manifest at ${main}, and there is none`);

  const sets = (d: Declared) => `${d.file}, line ${d.line} sets ${d.name}="${d.value}"`;
  const literal = (d: Declared) => (/^(true|True|TRUE)$/.test(d.value) ? true : /^(false|False|FALSE)$/.test(d.value) ? false : null);
  const top = said[0];
  if (top === undefined) return unsure(`no manifest izzy-ds read for ${variant} (${read.join(', ')}) sets ${insert.split(' ').at(-1)!.split('=')[0]}, and a library's manifest, which only a build merges in, may`);
  const open = said.find((d) => literal(d) === null);
  if (open !== undefined) return unsure(`${sets(open)}, whose value only a build resolves`);
  if (said.some((d) => literal(d) !== literal(top))) {
    if (top.certain && top.replaces && literal(top) === true) return null;
    return unsure(`${said.map(sets).join(' and ')}, and only a build tells what they merge to`);
  }
  const deciding = said.find((d) => d.certain);
  if (deciding === undefined) return unsure(`${said.map(sets).join(' and ')}, which may be a flavour of ${variant}: izzy-ds cannot tell the flavours of a combined variant apart`);
  if (literal(deciding) === true) return null;
  const script = mentions(moduleTokens, 'apply').find((k) => isIdent(moduleTokens[moduleTokens[k + 1]?.text === '(' ? k + 2 : k + 1], 'from'));
  if (script !== undefined) return unsure(`${sets(deciding)}, but ${moduleFile}, line ${moduleTokens[script]!.line} applies a script, which may name another manifest`);
  return problem(
    `${deciding.file}, line ${deciding.line}: its <application> sets ${deciding.name}="${deciding.value}", so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. ` +
      `Write \`${deciding.name}="true"\` there.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Material 3

const M3 = 'androidx.compose.material3:material3';
// the names of configurations a dependencies block calls; any other call there is the build's own function
const CONFIGURATION = /^(api|implementation|compileOnly|compileOnlyApi|runtimeOnly|annotationProcessor|coreLibraryDesugaring|baselineProfile|lintChecks|lintPublish|detektPlugins|ksp\w*|kapt\w*|\w+(Api|Implementation|CompileOnly|RuntimeOnly|AnnotationProcessor))$/;
const TESTS = /^(test|androidTest|screenshotTest)/;
// blocks of a dependencies block that add no dependency
const NO_DEPENDENCY = new Set(['constraints', 'components', 'modules', 'artifactTypes', 'attributesSchema']);

/** What one argument of a configuration names: modules, a BOM or a file (none), or why izzy-ds can't tell. */
type Named = { modules: string[] } | { hidden: string };

const isIdent = (t: Token | undefined, ...names: string[]): boolean => t?.kind === 'ident' && names.includes(t.text);

function namedBy(x: Token[], libs: Catalog | null): Named {
  const text = x.map((t) => t.text).join('');
  if (isIdent(x[0], 'platform', 'enforcedPlatform', 'kotlin', 'files', 'fileTree') && x[1]?.text === '(') return { modules: [] };
  if ((isIdent(x[0], 'project') && x[1]?.text === '(') || (isIdent(x[0], 'projects') && x[1]?.text === '.')) return { hidden: `depends on a project (${text}), whose own dependencies izzy-ds does not follow` };
  if (libs !== null && isIdent(x[0], 'libs') && x[1]?.text === '.' && isIdent(x[2], 'bundles')) {
    const accessor = x.slice(4).map((t) => t.text).join('');
    const bundle = [...(libs.tables.bundles?.entries() ?? [])].find(([key]) => accessorOf(key) === accessor)?.[1].value;
    const modules = (Array.isArray(bundle) ? bundle : []).map((key) => {
      const entry = typeof key === 'string' ? [...(libs.tables.libraries?.entries() ?? [])].find(([k]) => accessorOf(k) === accessorOf(key)) : undefined;
      return entry === undefined ? null : moduleOf(entry[1]);
    });
    return bundle === undefined || modules.includes(null) ? { hidden: `adds ${text}, a bundle izzy-ds cannot read` } : { modules: modules as string[] };
  }
  const coords = coordsOf(x, libs);
  return coords === null ? { hidden: `adds ${text}, which izzy-ds cannot resolve` } : { modules: [coords.module] };
}

// The arguments of a call, split at its own commas.
function argumentsOf(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let at: Token[] = [];
  for (const t of tokens) {
    if (t.text === ',' && t.kind === 'punct' && t.depth === tokens[0]!.depth) {
      out.push(at);
      at = [];
    } else at.push(t);
  }
  return [...out, at].filter((x) => x.length > 0);
}

// `group = "g", name = "n"` (Kotlin) or `group: 'g', name: 'n'` (Groovy) as `g:n`; null when it is not that form.
function byGroupAndName(args: Token[][]): string | null {
  const value = (name: string) => args.find((x) => x.length === 3 && isIdent(x[0], name) && (x[1]!.text === '=' || x[1]!.text === ':') && x[2]!.kind === 'string')?.[2]!.value;
  const group = value('group');
  const name = value('name');
  return typeof group === 'string' && typeof name === 'string' ? `${group}:${name}` : null;
}

interface Dependencies {
  main: string[]; // the modules on implementation and api
  m3Elsewhere: { on: string; line: number }[]; // Material 3 on another configuration that is not a test's
  hidden: string[]; // what may add a dependency izzy-ds does not see, each with its line
}

function dependenciesOf(app: AppModule): Dependencies {
  const { moduleFile, moduleTokens: tokens, scan } = app;
  const libs = scan.libs?.catalog ?? null;
  const out: Dependencies = { main: [], m3Elsewhere: [], hidden: [] };
  const hide = (t: Token, why: string) => out.hidden.push(`${moduleFile}, line ${t.line} ${why}`);
  const blocks = blocksNamed(tokens, 'dependencies');
  const buildscript = blocksNamed(tokens, 'buildscript').filter((b) => b.topLevel);
  for (const k of mentions(tokens, 'dependencies')) {
    if (buildscript.some((b) => k > b.open && k < b.close)) continue;
    const block = blocks.find((b) => b.nameAt === k);
    if (block === undefined || !block.topLevel) {
      hide(tokens[k]!, 'has dependencies in a form izzy-ds does not read');
      continue;
    }
    for (const [a, b] of statementsOf(tokens, block)) {
      const head = tokens[a]!;
      const next = tokens[a + 1];
      if (next?.text === '{' && NO_DEPENDENCY.has(head.text)) continue;
      const name = head.kind === 'string' ? head.value : head.kind === 'ident' ? head.text : undefined;
      const inParens = next?.text === '(';
      const args = a === b ? [] : tokens.slice(inParens ? a + 2 : a + 1, inParens ? closeOf(tokens, a + 1) : b + 1);
      if (typeof name !== 'string' || !CONFIGURATION.test(name) || args.length === 0) {
        hide(head, `has \`${head.text}\` in its dependencies, which izzy-ds does not read`);
        continue;
      }
      if (TESTS.test(name)) continue;
      const split = argumentsOf(args);
      const pair = byGroupAndName(split);
      for (const named of pair !== null ? [{ modules: [pair] }] : split.map((x) => namedBy(x, libs))) {
        const isMain = name === 'implementation' || name === 'api';
        if ('hidden' in named) {
          if (isMain) hide(head, named.hidden);
        } else if (isMain) out.main.push(...named.modules);
        else if (named.modules.includes(M3)) out.m3Elsewhere.push({ on: name, line: head.line });
      }
    }
  }
  return out;
}

// What the module's plugins, or a script it applies, may add.
function appliedBy(app: AppModule): string[] {
  const { moduleFile, moduleTokens: tokens, scan } = app;
  const { pluginIds, unresolved } = scanTokens(moduleFile, tokens, scan.libs);
  const plugins = [...pluginIds.filter((p) => !p.applyFalse && !KNOWN_PLUGIN.test(p.id)).map((p) => `${p.id} (line ${p.line})`), ...unresolved.filter((u) => !u.applyFalse).map((u) => `${u.expr} (line ${u.line})`)];
  const scripts = mentions(tokens, 'apply').filter((k) => {
    if (!startsStatement(tokens, k)) return false;
    const at = tokens[k + 1]?.text === '(' ? k + 2 : k + 1;
    return !(isIdent(tokens[at], 'plugin') && tokens[at + 2]?.kind === 'string'); // a plugin by id is in pluginIds
  });
  return [
    ...(plugins.length === 0 ? [] : [`${moduleFile} applies ${plugins.join(', ')}, which may add dependencies of ${plugins.length === 1 ? 'its' : 'their'} own`]),
    ...scripts.map((k) => `${moduleFile}, line ${tokens[k]!.line} applies something izzy-ds does not follow`),
  ];
}

// The first place in the settings, or in the build file of a project the module is inside, that may configure the module.
function configuredFromOutside(app: AppModule): string[] {
  const { gradleRoot, moduleFile, module, settingsFile, settingsTokens, scan } = app;
  const parts = module.split(':').filter((p) => p !== '');
  const dirs = parts.map((_, i) => join(gradleRoot, parts.slice(0, i).join('/')).replace(/\/$/, ''));
  const above = scan.files.filter((f) => f.rel !== moduleFile && dirs.some((d) => f.rel === join(d, 'build.gradle.kts') || f.rel === join(d, 'build.gradle')));
  return [{ rel: settingsFile, tokens: settingsTokens as Token[] | null }, ...above].flatMap(({ rel, tokens }) => {
    if (tokens === null) return [`${rel} can't be read for certain`];
    const own = ['plugins', 'buildscript', 'pluginManagement'].flatMap((n) => blocksNamed(tokens, n));
    const k = tokens.findIndex((t, i) => isIdent(t, 'dependencies', 'apply') && !own.some((b) => i > b.open && i < b.close));
    return k < 0 ? [] : [`${rel}, line ${tokens[k]!.line} may add dependencies to ${module}`];
  });
}

/** The note on Material 3, or null when the module's own `implementation` or `api` has it. */
export function material3Note(app: AppModule): SetupNote | null {
  const { module, moduleFile, moduleText, moduleTokens, scan } = app;
  const deps = dependenciesOf(app);
  if (deps.main.includes(M3)) return null;
  const libs = scan.libs?.catalog ?? null;
  const alias = [...(libs?.tables.libraries?.entries() ?? [])].find(([, entry]) => moduleOf(entry) === M3)?.[0];
  const coordinates = `${M3}${composeBoms({ tokens: moduleTokens, text: moduleText, libs }).boms.length > 0 ? '' : ':<version>'}`;
  const groovy = dialectOf(moduleFile) === 'groovy';
  const argument = alias !== undefined ? `libs.${accessorOf(alias)}` : groovy ? `'${coordinates}'` : `"${coordinates}"`;
  const line = `\`${groovy ? `implementation ${argument}` : `implementation(${argument})`}\``;

  // a library made of Material 3 may bring it in; a flavour's configuration may stand for every variant
  const related = deps.main.filter((m) => /material3/.test(m)).map((m) => `${moduleFile} has ${m}, which may bring it in`);
  const enough = (on: string) => !/^(debug|compileOnly|runtimeOnly)/.test(on);
  const flavored = deps.m3Elsewhere.filter((e) => enough(e.on)).map((e) => `${moduleFile}, line ${e.line} has it on ${e.on}, and izzy-ds cannot tell whether every variant gets it`);
  const hidden = [...flavored, ...related, ...deps.hidden, ...appliedBy(app), ...configuredFromOutside(app)];
  if (hidden.length > 0) {
    const shown = [...hidden.slice(0, 3), ...(hidden.length > 3 ? [`and ${hidden.length - 3} more such place${hidden.length === 4 ? '' : 's'}`] : [])];
    const read = [moduleFile, ...(scan.libs === null ? [] : [scan.libs.file])].join(' and ');
    return info(
      `could not tell whether ${module} has Material 3 (${M3}), which the generated DsMaterialTheme.kt imports: izzy-ds read ${read} and did not find it on implementation or api, but ${shown.join('; ')}. ` +
        `If the app does not compile without it, add ${line} to the dependencies block of ${moduleFile}.`,
    );
  }
  const only = deps.m3Elsewhere.length === 0 ? '' : ` It is on ${deps.m3Elsewhere.map((e) => `${e.on} (line ${e.line})`).join(' and ')} only, which is not enough.`;
  return problem(
    `${moduleFile}: its implementation and api dependencies do not have ${M3}, which the generated DsMaterialTheme.kt imports. The kit compiles that file into every variant of ${module}, so the app does not compile, unless another library happens to bring Material 3 in.${only} ` +
      `Add ${line} to its dependencies block.`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------

/** Both notes, in the order they are printed. */
export async function appNeeds(files: ProjectFiles, app: AppModule): Promise<SetupNote[]> {
  return [await rtlNote(files, app), material3Note(app)].filter((n) => n !== null);
}

// The module the config's options name, or why its files can't be read for certain.
async function moduleOfConfig(files: ProjectFiles, options: { gradleRoot: string; module: string; variant: string }): Promise<AppModule | string> {
  const { gradleRoot, module, variant } = options;
  const settingsFile = await settingsIn(files, gradleRoot);
  const settingsText = settingsFile === null ? null : await files.text(settingsFile);
  if (settingsFile === null || settingsText === null) return `${gradleRoot} has no settings.gradle(.kts)`;
  const settingsTokens = lexGradle(settingsText, dialectOf(settingsFile));
  const membership = settingsMembership(settingsFile, settingsTokens, gradleRoot);
  if (membership.modules !== null && !membership.modules.has(module)) return `${settingsFile} does not include ${module} (platforms.android.options.module)`;
  const parts = module.split(':').filter((p) => p !== '');
  const named = parts.some((_, i) => membership.named.has(`:${parts.slice(0, i + 1).join(':')}`));
  if (membership.unread !== null && (membership.movesAny !== null || named)) return membership.unread;
  const moduleDir = join(gradleRoot, parts.join('/'));
  const builds = (await files.list(moduleDir)).filter((e) => !e.dir && (e.name === 'build.gradle.kts' || e.name === 'build.gradle')).map((e) => join(moduleDir, e.name));
  const moduleText = builds.length === 1 ? await files.text(builds[0]!) : null;
  if (moduleText === null) return `${moduleDir} holds ${builds.length === 0 ? 'no build.gradle(.kts)' : 'both build.gradle and build.gradle.kts'}`;
  const moduleFile = builds[0]!;
  let moduleTokens: Token[];
  try {
    moduleTokens = lexGradle(moduleText, dialectOf(moduleFile));
  } catch (err) {
    if (err instanceof GradleScriptError) return `${moduleFile}, ${err.message}`;
    throw err;
  }
  const scan = await scanProject(files, gradleRoot, libsUnreadable(settingsFile, settingsTokens) === null);
  return { module, gradleRoot, moduleDir, moduleFile, moduleText, moduleTokens, variant, settingsFile, settingsTokens, scan };
}

/** The adapter's setupNotes: both notes on the module the config names. Reads files only. */
export async function androidSetupNotes(root: string, config: Config): Promise<SetupNote[]> {
  let options;
  try {
    options = androidOptionsFrom(config);
  } catch (err) {
    if (err instanceof ConfigError) return []; // the check reports the options it can't use, by field
    throw err;
  }
  const files = new ProjectFiles(root, new Map());
  let app: AppModule | string;
  try {
    app = await moduleOfConfig(files, options);
  } catch (err) {
    if (err instanceof AndroidInstallError) app = `${err.file} is not a file or folder izzy-ds reads for certain (${err.message.split(': ')[0]})`;
    else if (err instanceof GradleScriptError) app = `the settings file of ${options.gradleRoot}, ${err.message}`;
    else throw err;
  }
  if (typeof app !== 'string') return appNeeds(files, app);
  return [info(`could not tell whether ${options.module} mirrors its layout right to left (android:supportsRtl) or has Material 3 (${M3}): ${app}.`)];
}
