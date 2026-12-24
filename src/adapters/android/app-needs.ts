// What the app module must have itself for the kit's work to hold, read from its own files without a build, and said by
// `doctor` (the adapter's setupNotes) and by the install (its `next` lines), never as a refusal:
//   - `android:supportsRtl="true"` (issue #170). Without it Android never mirrors the app's layout, and every render
//     matrix has right-to-left configurations (buildRenderMatrix's own pseudo-locale rows, whatever the locales are).
// A `problem` is what these files show. Where something in them can hide the answer (a placeholder, a merge rule), the note is an `info` that names it: a build would tell, and none is run here.
import { XMLValidator } from 'fast-xml-parser';
import type { SetupNote } from '../../core/adapter.js';
import { ConfigError, type Config } from '../../core/config.js';
import { androidOptionsFrom } from './options.js';
import { AndroidInstallError, ProjectFiles } from './install-io.js';
import { settingsIn, settingsMembership } from './install-project.js';
import { dialectOf, GradleScriptError, lexGradle, mentions, type Token } from './gradle-script.js';
import { ANDROID_NS, lineOf, nsAttr, scopeOf, TOOLS_NS } from './manifest-xml.js';
import { childrenOf, RES_PARSER, startOf, tagOf, type XmlNode } from './res-xml.js';

/** The app module as the install, or the config's options, found it. */
export interface AppModule {
  module: string; // ':app'
  gradleRoot: string;
  moduleDir: string;
  moduleFile: string;
  moduleTokens: Token[];
  variant: string; // 'debug', or '<flavours>Debug'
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

/** The notes, in the order they are printed. */
export async function appNeeds(files: ProjectFiles, app: AppModule): Promise<SetupNote[]> {
  return [await rtlNote(files, app)].filter((n) => n !== null);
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
  return { module, gradleRoot, moduleDir, moduleFile, moduleTokens, variant };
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
  let app: AppModule | string;
  try {
    app = await moduleOfConfig(files, options);
  } catch (err) {
    if (err instanceof AndroidInstallError) app = `${err.file} is not a file or folder izzy-ds reads for certain (${err.message.split(': ')[0]})`;
    else if (err instanceof GradleScriptError) app = `the settings file of ${options.gradleRoot}, ${err.message}`;
    else throw err;
  }
  if (typeof app !== 'string') return appNeeds(files, app);
  return [info(`could not tell whether ${options.module} mirrors its layout right to left (android:supportsRtl): ${app}.`)];
}
