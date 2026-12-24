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

const RTL = 'android:supportsRtl="true"';

/** What one manifest says of the attribute: its value, nothing (null), or why that can't be told. */
type RtlSaid = { value: string; line: number } | { unsure: string } | null;

function rtlIn(file: string, text: string): RtlSaid {
  if (XMLValidator.validate(text) !== true) return { unsure: `${file} can't be read as XML` };
  const root = (RES_PARSER.parse(text) as XmlNode[]).find((n) => tagOf(n) === 'manifest');
  if (root === undefined) return { unsure: `${file} has no <manifest> root element` };
  const apps = childrenOf(root, 'manifest').filter((n) => tagOf(n) === 'application');
  if (apps.length === 0) return null;
  if (apps.length > 1) return { unsure: `${file} has ${apps.length} <application> elements` };
  const app = apps[0]!;
  const scope = scopeOf(app, scopeOf(root, new Map()));
  const line = lineOf(text, startOf(app));
  const value = nsAttr(file, text, app, scope, ANDROID_NS, 'supportsRtl');
  if (value !== undefined) return { value, line };
  // the merge rules by which this manifest drops what one of a lower priority says
  const node = nsAttr(file, text, app, scope, TOOLS_NS, 'node');
  if (node !== undefined && node !== 'merge') return { unsure: `${file}, line ${line}: the <application> has tools:node="${node}", which changes what the merge keeps` };
  if (/(^|[\s,:])supportsRtl([\s,]|$)/.test(nsAttr(file, text, app, scope, TOOLS_NS, 'remove') ?? '')) return { unsure: `${file}, line ${line}: the <application> has tools:remove for that attribute` };
  return null;
}

/**
 * The note on `android:supportsRtl`, or null when the module's manifests set it to true. They are read in the order the
 * manifest merger ranks them (developer.android.com, "Manage manifest files"): the variant's, the build type's, the
 * flavour's, the main one; the first that has the attribute decides.
 */
export async function rtlNote(files: ProjectFiles, app: AppModule): Promise<SetupNote | null> {
  const { module, moduleDir, moduleFile, moduleTokens, variant } = app;
  const flavors = variant.endsWith('Debug') ? variant.slice(0, -'Debug'.length) : '';
  const manifestOf = (set: string) => join(moduleDir, `src/${set}/AndroidManifest.xml`);
  const main = manifestOf('main');
  const read: string[] = [];
  const unsure = (why: string) =>
    info(`could not tell whether ${module} mirrors its layout right to left, which the rendered checks need: ${why}. If no manifest of the app sets it, add \`${RTL}\` to the <application> of ${main}.`);
  const moved = [...mentions(moduleTokens, 'manifest'), ...mentions(moduleTokens, 'setRoot')].sort((a, b) => a - b)[0];
  if (moved !== undefined) return unsure(`${moduleFile}, line ${moduleTokens[moved]!.line} sets where a manifest is, which izzy-ds does not follow`);
  const saidIn = async (file: string): Promise<RtlSaid> => {
    try {
      const text = await files.text(file);
      if (text === null) return null;
      read.push(file);
      return rtlIn(file, text);
    } catch (err) {
      if (err instanceof AndroidInstallError) return { unsure: `${file} was not read for certain (${err.message.split(': ')[0]})` };
      throw err;
    }
  };
  for (const set of flavors === '' ? [variant, 'main'] : [variant, 'debug', flavors, 'main']) {
    const file = manifestOf(set);
    const said = await saidIn(file);
    if (said === null) continue;
    if ('unsure' in said) return unsure(said.unsure);
    if (/^(true|True|TRUE)$/.test(said.value)) return null;
    if (!/^(false|False|FALSE)$/.test(said.value)) return unsure(`${file}, line ${said.line} has android:supportsRtl="${said.value}", whose value only a build resolves`);
    return problem(`${file}, line ${said.line}: its <application> sets android:supportsRtl="${said.value}", so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. Write \`${RTL}\` there.`);
  }
  if (read.length === 0) return unsure(`izzy-ds looked for the module's own manifest at ${main}, and there is none`);
  // a variant of several flavours ('freeStagingDebug'): each flavour's own folder is not told apart from its name
  if (/[A-Z]/.test(flavors)) {
    for (const e of await files.list(join(moduleDir, 'src'))) {
      const file = manifestOf(e.name);
      if (!e.dir || read.includes(file) || !flavors.toLowerCase().includes(e.name.toLowerCase())) continue;
      if ((await saidIn(file)) !== null) return unsure(`${file} may be a flavour of ${variant}, and izzy-ds cannot tell the flavours of a combined variant apart`);
    }
  }
  const at = read.includes(main) ? `${main}: its <application>` : `${read.join(', ')}: the <application>`;
  return problem(
    `${at} has no ${RTL}, so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. ` +
      `Add \`${RTL}\` to that <application>. izzy-ds read the module's own manifests for ${variant} (${read.join(', ')}); a library's manifest is merged in only by a build and was not read.`,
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
