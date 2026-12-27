// The Android install steps (Plan 6 Task 11) for a Jetpack Compose project. Callers, once registered: setup
// (src/lifecycle/setup.ts, for `izzy-ds init` and `adopt`) and `update` (src/lifecycle/update.ts, with mode 'adopt'); the
// adopt levels (src/lifecycle/adopt/levels.ts) call only the iOS adapter's, and `sync` plans none. Pure: it reads the
// project and the kit, and never writes; Plan 3 applies the steps. In order:
//   1. the kit's files at .izzy-ds/android (owner kit), and the kit's version catalog rendered from compat.json.
//   2. an edit of the settings file: `includeBuild("<rel>/.izzy-ds/android")` as the first line of pluginManagement.
//   3. an edit of the module's build file: the plugin, the `izzyDs { }` block, the instrumented tests' Compose BOM.
//   4. the debug manifest with the gallery activity, and the app's gallery object (only when it is not there yet).
//   5. the CI workflow, the config patch (globs of the module, options gradleRoot/module/variant), `tools fetch android`
//      and the ignore block for what Gradle writes into the included kit build.
// Always emitted, and so a second run's list holds them: the kit-file, catalog and workflow creates (identical to the
// files on disk), the config patch and the run step; none of them changes a byte. The two edits, the manifest, the gallery
// object and the ignore block appear only where they are not there yet.
// Never a wrong edit: one top-level block of the wanted kind or a refusal that names the file and the lines to add by hand
// (AndroidInstallError); never half: a module that can't be edited refuses the whole install.
import path from 'node:path';
import { loadCompat } from '../../core/compat.js';
import { kotlinIdentifier, xmlAttr } from '../../core/escape.js';
import { packageRoot } from '../../core/package-root.js';
import { gapRemedy, lookedElsewhere } from '../../check/gaps.js';
import { withHint } from '../../check/hints.js';
import { gapProblem, gapsOnce, literalGlobPrefix, readingGap, type RepoGap } from '../../core/glob.js';
import { inConfig, yours, type RefusedOption } from '../../core/option-refusal.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { InstallContext, InstallGap, PlanStep } from '../../core/seams.js';
import { BlockError, upsertBlock } from '../../lifecycle/plan/blocks.js';
import { appNeeds } from './app-needs.js';
import { androidDistDir, androidOptionsFrom } from './options.js';
import { kitFiles, renderKitCatalog } from './kit-catalog.js';
import { AndroidInstallError, ProjectFiles, refuseLinks, unlisted } from './install-io.js';
import { lexOrRefuse, namespaceOf, planModule, planSettings, type Planned } from './install-gradle.js';
import { buildFileIn, findRoot, gradleText, kitMentionProblem, KIT_DIR_REL, KNOWN_PLUGIN, libsUnreadable, moduleCandidates, readHidden, ROBORAZZI_ID, ROOT_MEANS, roborazziUnderModule, scanProject, scanTokens, SETTINGS_NAMES, settingsIn, settingsMembership, VARIANT_SHAPERS, versionProblems, within, type Request } from './install-project.js';
import { blocksNamed, dialectOf, lexGradle, mentions } from './gradle-script.js';
import { XMLValidator } from 'fast-xml-parser';
import { ANDROID_NS, lineOf, nsAttr, scopeOf, TOOLS_NS, type Scope } from './manifest-xml.js';
import { attrsOf, childrenOf, RES_PARSER, startOf, tagOf, type XmlNode } from './res-xml.js';
import { CI_RENDERED_SOURCES } from './versions.js';
import { ANDROID_WORKFLOW_PATH, renderAndroidWorkflow } from './workflow.js';

export { AndroidInstallError } from './install-io.js';

const join = (a: string, b: string) => (a === '.' || a === '' ? b : `${a}/${b}`);
const MODULE_PATH = /^:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*$/;
const GALLERY_ACTIVITY = 'agency.izzy.ds.kit.IzzyDsGalleryActivity';

// A comment or CDATA of a manifest blanked, the length kept
const maskXml = (text: string): string => text.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, (m) => m.replace(/[^\r\n]/g, ' '));

function activityXml(p: string, gallery: string, indent: string, eol: string): string {
  const lines = [
    '<activity',
    `    ${p}:name="${GALLERY_ACTIVITY}"`,
    `    ${p}:exported="false">`,
    '    <meta-data',
    `        ${p}:name="izzyds.gallery"`,
    `        ${p}:value="${xmlAttr(gallery)}" />`,
    '</activity>',
  ];
  return lines.map((l) => `${indent}${l}${eol}`).join('');
}

/** What a debug manifest holds of the gallery wiring, read from its parsed structure. */
interface ManifestState {
  prefix: string | null; // the prefix the root element binds to the Android namespace
  gallery: string | null; // the class the wired activity's izzyds.gallery meta-data names, when it is wired
  missing: string | null; // why an activity that is there is not wired (a half-wired one), or null
  applications: number;
  galleryActivities: number; // the application's activity elements whose Android name is the gallery activity
}

function readManifest(file: string, text: string): ManifestState {
  if (XMLValidator.validate(text) !== true) throw new AndroidInstallError(file, `${file} can't be read as XML, so izzy-ds cannot tell whether the gallery activity is there. Fix the file, then run the install again.`);
  const tree = RES_PARSER.parse(text) as XmlNode[];
  const root = tree.find((n) => tagOf(n) === 'manifest');
  if (root === undefined) throw new AndroidInstallError(file, `${file} has no <manifest> root element, so izzy-ds does not edit it. Fix the file, then run the install again.`);
  const attrs = attrsOf(root);
  const bound = (ns: string) => {
    const names = Object.keys(attrs).filter((k) => k.startsWith('xmlns:') && attrs[k] === ns).map((k) => k.slice('xmlns:'.length));
    return names.includes('android') ? 'android' : (names[0] ?? null);
  };
  // the prefix the install writes its activity with: the root's; every attribute is read by namespace and local name
  const p = bound(ANDROID_NS);
  const rootScope = scopeOf(root, new Map());
  const apps = childrenOf(root, 'manifest').filter((n) => tagOf(n) === 'application');
  const state: ManifestState = { prefix: p, gallery: null, missing: null, applications: apps.length, galleryActivities: 0 };
  if (p === null || apps.length !== 1) return state;
  const appScope = scopeOf(apps[0]!, rootScope);
  const activities = childrenOf(apps[0]!, 'application')
    .filter((n) => tagOf(n) === 'activity')
    .map((n) => ({ n, scope: scopeOf(n, appScope) }))
    .filter(({ n, scope }) => nsAttr(file, text, n, scope, ANDROID_NS, 'name') === GALLERY_ACTIVITY);
  state.galleryActivities = activities.length;
  if (activities.length === 0) return state;
  const at = (n: XmlNode) => `line ${lineOf(text, startOf(n))}`;
  if (activities.length > 1) return { ...state, missing: `${activities.length} activity elements name ${GALLERY_ACTIVITY} (${activities.map(({ n }) => at(n)).join(', ')}); keep one` };
  const { n: activity, scope } = activities[0]!;
  const nodeOf = (n: XmlNode, sc: Scope) => nsAttr(file, text, n, sc, TOOLS_NS, 'node') ?? '';
  const removing = (n: XmlNode, sc: Scope) => ['remove', 'removeAll'].includes(nodeOf(n, sc));
  if (removing(activity, scope)) return { ...state, missing: `the activity ${GALLERY_ACTIVITY} (${at(activity)}) has tools:node="${nodeOf(activity, scope)}", which removes it from the merged manifest; remove that attribute` };
  const meta = childrenOf(activity, 'activity')
    .filter((n) => tagOf(n) === 'meta-data')
    .map((n) => ({ n, sc: scopeOf(n, scope) }))
    .filter(({ n, sc }) => nsAttr(file, text, n, sc, ANDROID_NS, 'name') === 'izzyds.gallery' && !removing(n, sc));
  const value = meta.length === 1 ? nsAttr(file, text, meta[0]!.n, meta[0]!.sc, ANDROID_NS, 'value') : undefined;
  if (value === undefined || value === '') {
    return { ...state, missing: `the activity ${GALLERY_ACTIVITY} (${at(activity)}) has ${meta.length > 1 ? 'more than one' : 'no'} <meta-data ${p}:name="izzyds.gallery" ${p}:value="<the gallery object>" /> child${meta.length > 1 ? '' : ', which names the gallery object'}` };
  }
  return { ...state, gallery: value };
}

/** The manifest step (null when the gallery activity is wired) and the gallery class the manifest names, or will. */
function planManifest(file: string, text: string | null, defaultGallery: string): { step: PlanStep | null; gallery: string } {
  if (text === null) {
    const eol = '\n';
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      `<manifest xmlns:android="${ANDROID_NS}">`,
      '',
      '    <application>',
      activityXml('android', defaultGallery, '        ', eol).replace(/\n$/, ''),
      '    </application>',
      '',
      '</manifest>',
      '',
    ].join(eol);
    return { step: { kind: 'create', path: file, contents: body, owner: 'project' }, gallery: defaultGallery };
  }
  const state = readManifest(file, text);
  const byHand = (p: string) => `add \`<activity ${p}:name="${GALLERY_ACTIVITY}" ${p}:exported="false"><meta-data ${p}:name="izzyds.gallery" ${p}:value="${defaultGallery}"/></activity>\` inside the application element of ${file}.`;
  if (state.prefix === null) {
    throw new AndroidInstallError(file, `${file}: its manifest element binds no prefix to the Android namespace, so the gallery activity's attributes would have none. Add \`xmlns:android="${ANDROID_NS}"\` to the <manifest> element, then run the install again (or ${byHand('android')})`);
  }
  if (state.missing !== null) throw new AndroidInstallError(file, `${file}: ${state.missing}. izzy-ds does not edit a half-wired gallery activity; the install is refused whole, never half. Or remove the activity and run the install again.`);
  if (state.gallery !== null) return { step: null, gallery: state.gallery };
  const closes = [...maskXml(text).matchAll(/<\/application\s*>/g)];
  if (state.applications !== 1 || closes.length !== 1) {
    throw new AndroidInstallError(file, `${file} has ${state.applications} application elements${closes.length === 0 && state.applications === 1 ? ', written as <application … /> with no end tag' : ''}, and izzy-ds adds the gallery activity only inside exactly one with an end tag. The install is refused whole, never half: ${byHand(state.prefix)}`);
  }
  const at = closes[0]!.index;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const ownLine = /^[ \t]*$/.test(text.slice(start, at));
  const closeIndent = /^[ \t]*/.exec(text.slice(start))![0];
  const piece = activityXml(state.prefix, defaultGallery, `${closeIndent}    `, eol);
  const after = ownLine ? text.slice(0, start) + piece + text.slice(start) : `${text.slice(0, at)}${eol}${piece}${closeIndent}${text.slice(at)}`;
  const again = readManifest(file, after);
  if (again.galleryActivities !== 1 || again.missing !== null || again.gallery !== defaultGallery) throw new AndroidInstallError(file, `${file}: izzy-ds could not add the gallery activity and read it back for certain, so it changed nothing. ${byHand(state.prefix)}`);
  return { step: { kind: 'integrate', path: file, before: text, after, description: `Add the kit's gallery activity to ${file} (debug builds only: the file is in src/debug)` }, gallery: defaultGallery };
}

function galleryObject(pkg: string, name: string): string {
  return [
    '// The app\'s component gallery for izzy-ds: list the entries the rendered checks should show.',
    `package ${pkg.split('.').map((s) => kotlinIdentifier(s)).join('.')}`,
    '',
    'import agency.izzy.ds.kit.DsGallery',
    'import agency.izzy.ds.kit.DsGalleryEntry',
    '',
    `object ${kotlinIdentifier(name)} : DsGallery {`,
    '    override val entries: List<DsGalleryEntry> = emptyList()',
    '}',
    '',
  ].join('\n');
}

// the source roots of the source sets the selected variant compiles (main, debug, and for <flavors>Debug the flavors'
// and the variant's own: the same list the source globs use)
const sourceRoots = (sourceSets: readonly string[]): string[] => sourceSets.flatMap((s) => [`src/${s}/kotlin`, `src/${s}/java`]);
const MAX_SOURCES = 5000;

/**
 * Where the module's debug or main sources declare `fqn` (a top-level class, object or interface in its package),
 * found by its tokens; the file name is only a cheap filter. `unread` lists the files that mention the name but can't be
 * read for certain, `gaps` the source folders that can't be listed.
 */
async function declarationsOf(files: ProjectFiles, moduleDir: string, fqn: string, sourceSets: readonly string[]): Promise<{ found: string[]; unread: string[]; gaps: RepoGap[] }> {
  const dot = fqn.lastIndexOf('.');
  const pkg = dot < 0 ? '' : fqn.slice(0, dot);
  const name = fqn.slice(dot + 1);
  const found: string[] = [];
  const unread: string[] = [];
  const sources: string[] = [];
  const gaps: RepoGap[] = [];
  const walkDir = async (dir: string, depth: number): Promise<void> => {
    for (const e of await files.list(dir, gaps)) {
      if (sources.length > MAX_SOURCES) return;
      if (e.dir) {
        if (depth < 20) await walkDir(join(dir, e.name), depth + 1);
      } else if (/\.(kt|java)$/.test(e.name)) sources.push(join(dir, e.name));
    }
  };
  for (const r of sourceRoots(sourceSets)) await walkDir(join(moduleDir, r), 0);
  for (const p of ctxPlannedSources(files, moduleDir, sourceSets)) if (!sources.includes(p)) sources.push(p);
  for (const rel of sources) {
    let text: string | null;
    try {
      text = await files.text(rel);
    } catch (err) {
      const gap = await readingGap(files.root, rel, err); // a folder that can be listed and not entered
      if (gap === null) throw err;
      gaps.push(gap);
      continue;
    }
    if (text === null || !text.includes(name)) continue;
    let tokens;
    try {
      tokens = lexGradle(text, 'kotlin');
    } catch {
      unread.push(rel);
      continue;
    }
    const pk = tokens.findIndex((t) => t.depth === 0 && t.kind === 'ident' && t.text === 'package');
    let filePkg = '';
    if (pk >= 0) {
      const parts: string[] = [];
      for (let j = pk + 1; j < tokens.length && tokens[j]!.line === tokens[pk]!.line; j++) if (tokens[j]!.kind === 'ident') parts.push(tokens[j]!.text);
      filePkg = parts.join('.');
    }
    if (filePkg !== pkg) continue;
    if (tokens.some((t, k) => t.depth === 0 && t.kind === 'ident' && t.text === name && ['object', 'class', 'interface'].includes(tokens[k - 1]?.text ?? ''))) found.push(rel);
  }
  return { found, unread, gaps };
}

const ctxPlannedSources = (files: ProjectFiles, moduleDir: string, sourceSets: readonly string[]): string[] => sourceRoots(sourceSets).flatMap((r) => files.plannedUnder(join(moduleDir, r))).filter((p) => /\.(kt|java)$/.test(p));

// Review codex-1 #2: another Gradle build's folder is a gradleRoot a retry can run with only where a project that build
// includes applies com.android.application; a build izzy-ds can't read, or one with no app in it (a convention plugins'
// build-logic), is not offered.
async function holdsApp(files: ProjectFiles, dir: string): Promise<boolean> {
  // no gap to say here: it decides only whether a retry is suggested for another build, which the refusal names either way
  try {
    const settings = await settingsIn(files, dir, []);
    const text = settings === null ? null : await gradleText(files, settings);
    if (settings === null || text === null) return false;
    const tokens = lexOrRefuse(settings, text, 'none');
    const membership = settingsMembership(settings, tokens, dir);
    if (membership.modules === null) return false;
    const scanned = await scanProject(files, dir, libsUnreadable(settings, tokens) === null, []);
    return moduleCandidates(scanned.files, dir, membership.modules).length > 0;
  } catch (e) {
    if (e instanceof AndroidInstallError) return false;
    throw e;
  }
}

/** Whether a file holds the block as the step would write it. A broken block is not held: the plan reports it as a conflict. */
function holdsBlock(text: string, { path: rel, marker, block }: { path: string; marker: string; block: string }): boolean {
  try {
    return upsertBlock(text, rel, marker, block) === text;
  } catch (err) {
    if (err instanceof BlockError) return false;
    throw err;
  }
}

/** The Android install steps for `ctx.config` (see the header). Reads, never writes. */
export async function androidInstallSteps(ctx: InstallContext, kitDir = path.join(packageRoot(), 'native-dist/android/kit')): Promise<PlanStep[]> {
  const { root, config } = ctx;
  const files = new ProjectFiles(root, ctx.plannedFiles);
  const opts = androidOptionsFrom(config);
  const raw = (config.platforms.android?.options ?? {}) as Record<string, unknown>;
  const compat = await loadCompat();

  // the Gradle root and its settings file
  // what could not be looked at (issue #253): `outside` while the Gradle root was searched for, `inside` in this build
  const outside: RepoGap[] = [];
  const inside: RepoGap[] = [];
  const gradleRoot = await findRoot(files, config, outside);
  const settingsFile = await settingsIn(files, gradleRoot, inside);
  if (settingsFile === null) {
    if (inside.length > 0) throw unlisted(inside[0]!, 'izzy-ds can\'t read the Gradle settings');
    for (const name of SETTINGS_NAMES) await refuseLinks(root, join(gradleRoot, name));
    throw new AndroidInstallError(gradleRoot, (d) => `${gradleRoot} has no settings.gradle(.kts), so it is not a Gradle root. Set platforms.android.options.gradleRoot${inConfig(d)} to the folder that holds it.`, yours('gradleRoot', 'folder', ROOT_MEANS));
  }
  const settingsText = (await gradleText(files, settingsFile))!;
  // the Gradle command the `next` lines print: the root's wrapper when it has one, else an installed Gradle
  const rootEntries = await files.list(gradleRoot, inside);
  const gradleCmd = rootEntries.some((e) => !e.dir && e.name === 'gradlew') ? './gradlew' : 'gradle';
  const hasBuildSrc = rootEntries.some((e) => e.dir && e.name === 'buildSrc');
  const kitRel = path.posix.relative(gradleRoot === '.' ? '' : gradleRoot, KIT_DIR_REL);
  const settingsTokens = lexOrRefuse(settingsFile, settingsText, `add \`includeBuild("${kitRel}")\` as the first line of the \`pluginManagement { }\` block at the top of ${settingsFile}.`);
  const membership = settingsMembership(settingsFile, settingsTokens, gradleRoot);
  const libsWhy = libsUnreadable(settingsFile, settingsTokens);
  const scan = await scanProject(files, gradleRoot, libsWhy === null, inside);
  // the projects of this build whose build file could not be looked at; where the settings don't tell which those are, every
  // folder of the build may hold one
  const hiddenProjects = membership.modules === null ? null : await readHidden(files, scan, membership.modules, inside);
  const scanned = scan.files;
  // a renamed accessor leaves the default catalog the one Gradle builds: what izzy-ds lacks is the other name
  const libsNote =
    libsWhy === null ? ''
    : mentions(settingsTokens, 'defaultLibrariesExtensionName').length > 0 ? ` (${libsWhy}: izzy-ds reads gradle/libs.versions.toml, but does not resolve aliases written with another accessor than libs)`
    : ` (${libsWhy}, so izzy-ds does not read gradle/libs.versions.toml)`;
  // review codex-1 #2: the module a retry names is an app module izzy-ds identified (the first, where it found several),
  // else the developer's to choose, never ":app" or the first include whatever it is
  const includes = membership.modules === null ? [] : [...membership.modules.keys()];
  const chooseModule = yours('module', 'module', `the Gradle path of the app module${includes.length === 0 ? '' : `, one of the projects ${settingsFile} includes (${includes.join(', ')})`}`);
  const appModule = (): RefusedOption => {
    if (membership.modules === null) return chooseModule;
    const found = moduleCandidates(scanned, gradleRoot, membership.modules);
    return found.length === 0 ? chooseModule : { key: 'module', example: found[0]!.module };
  };

  // the module: one the settings include, by option or by what its build file applies
  let module = opts.module;
  if (!Object.hasOwn(raw, 'module')) {
    if (membership.unread !== null) {
      throw new AndroidInstallError(settingsFile, (d) => `${membership.unread}, so izzy-ds cannot tell which projects the build has. Set platforms.android.options.module${inConfig(d)} to the app module (for example ":app"); its build file must be where Gradle looks by default, and the settings must say nothing else about it.`, chooseModule);
    }
    const included = [buildFileIn(scanned, gradleRoot), ...[...membership.modules!.values()].map((dir) => buildFileIn(scanned, dir))].filter((f) => f !== undefined);
    const unreadIncluded = included.filter((f) => f.lexError !== null);
    if (unreadIncluded.length > 0) {
      throw new AndroidInstallError(unreadIncluded[0]!.rel, (d) => `${unreadIncluded.map((f) => `${f.rel}, ${f.lexError}`).join('; ')}: izzy-ds cannot read ${unreadIncluded.length === 1 ? 'this build file' : 'these build files'} of a project that ${settingsFile} includes, so it cannot tell whether ${unreadIncluded.length === 1 ? 'that project is' : 'those projects are'} the app. Set platforms.android.options.module${inConfig(d)} to the app module (for example ":app").`, chooseModule);
    }
    // a request with apply false never makes its project an app, resolved or not
    const aliases = included.flatMap((f) => f.unresolved.filter((u) => !u.applyFalse));
    if (aliases.length > 0) {
      throw new AndroidInstallError(aliases[0]!.file, (d) => `${aliases.map((u) => `${u.file}, line ${u.line} applies the plugin alias ${u.expr}`).join('; ')}: izzy-ds cannot resolve it${libsNote}, so it cannot tell which module is the app. Set platforms.android.options.module${inConfig(d)} (for example ":app").`, chooseModule);
    }
    const found = moduleCandidates(scanned, gradleRoot, membership.modules!);
    if (found.length !== 1) {
      const others = (d: boolean) => found.length === 0 && scan.otherBuilds.length > 0 ? ` ${scan.otherBuilds.join(', ')} ${scan.otherBuilds.length === 1 ? 'is the settings file' : 'are the settings files'} of another Gradle build, which ${settingsFile} does not include: if the app is there, set platforms.android.options.gradleRoot${inConfig(d)} to its folder.` : '';
      // review codex-1 #2: with no app module here and one other build that holds one, the retry points the install there
      const otherDirs: string[] = [];
      for (const f of found.length === 0 ? scan.otherBuilds : []) if (await holdsApp(files, path.posix.dirname(f))) otherDirs.push(path.posix.dirname(f));
      const option: RefusedOption =
        found.length > 0 ? { key: 'module', example: found[0]!.module }
        : otherDirs.length === 1 ? { key: 'gradleRoot', example: otherDirs[0]! }
        : otherDirs.length > 1 ? yours('gradleRoot', 'folder', `${ROOT_MEANS} that holds the app: one of ${otherDirs.join(', ')}, which each hold an app module`)
        : chooseModule;
      throw new AndroidInstallError(gradleRoot, (d) => `${found.length === 0 ? `no project that ${settingsFile} includes applies com.android.application` : `${found.length} projects that ${settingsFile} includes apply com.android.application (${found.map((m) => m.module).join(', ')})`}${lookedElsewhere(gapsOnce([...outside, ...inside]))}. izzy-ds installs into one module and does not guess: set platforms.android.options.module${inConfig(d)} (for example ":app").${others(d)}`, option);
    }
    module = found[0]!.module;
  }
  if (module === ':') {
    throw new AndroidInstallError(gradleRoot, `the app is the root project of ${gradleRoot}: the checks address a module as <module>:<task>, which the root project has no name for. Move the app into a module (for example :app) and run the install again.`);
  }
  if (!MODULE_PATH.test(module)) throw new AndroidInstallError(gradleRoot, `platforms.android.options.module ${JSON.stringify(module)} is not a Gradle module path such as ":app" or ":apps:main".`, appModule());
  if (membership.modules !== null && !membership.modules.has(module)) {
    throw new AndroidInstallError(settingsFile, `platforms.android.options.module is ${module}, which ${settingsFile} does not include (its include statements name ${[...membership.modules.keys()].join(', ') || 'no project'}). Set the option to the app module, or include it in the settings.`, appModule());
  }
  if (membership.unread !== null) {
    // the settings can't be read whole: the module option is taken only where Gradle's defaults are sure to hold for it
    // the module and every project it is inside: a parent's folder moves the module's with it
    const parts = module.slice(1).split(':');
    const chain = [':', ...parts.map((_, i) => `:${parts.slice(0, i + 1).join(':')}`)];
    const saidOf = chain.map((p) => ({ p, line: membership.named.get(p) })).find((x) => x.line !== undefined);
    if (membership.movesAny !== null || saidOf !== undefined) {
      const why = membership.movesAny !== null ? `${membership.movesAny} may change any project's folder or build file` : `${settingsFile}, line ${saidOf!.line} names ${saidOf!.p}${saidOf!.p === module ? '' : `, a project ${module} is inside`}`;
      throw new AndroidInstallError(settingsFile, `${membership.unread}, and ${why}: izzy-ds cannot tell which build file Gradle reads for ${module}. Set up this module by hand, or make the settings include it by a literal include with its build file where Gradle looks by default.`);
    }
  }
  const moduleDir = join(gradleRoot, module.slice(1).split(':').join('/'));
  const globDir = literalGlobPrefix(moduleDir);
  if (globDir === null) {
    throw new AndroidInstallError(moduleDir, `the module folder ${moduleDir} holds a character a glob of .izzy-ds/config.json cannot hold literally ({, }, \\, "..", a leading ! or a trailing , or |). Rename the folder, or set platforms.android.source and the other globs by hand.`);
  }
  await refuseLinks(root, moduleDir);
  const unlistedModule: RepoGap[] = [];
  const listed = (await files.list(moduleDir, unlistedModule)).filter((e) => !e.dir && (e.name === 'build.gradle.kts' || e.name === 'build.gradle')).map((e) => e.name);
  if (unlistedModule.length > 0) throw unlisted(unlistedModule[0]!, `izzy-ds can't tell which file Gradle reads for ${module}`);
  if (listed.length !== 1) {
    for (const name of ['build.gradle.kts', 'build.gradle']) await refuseLinks(root, join(moduleDir, name));
    throw new AndroidInstallError(moduleDir, `${moduleDir} holds ${listed.length === 0 ? 'no build.gradle(.kts)' : 'both build.gradle and build.gradle.kts'}, so izzy-ds cannot tell which file Gradle reads for ${module}. Set platforms.android.options.module to the app module, and keep one build file in it.`, appModule());
  }
  const moduleFile = join(moduleDir, listed[0]!);
  const moduleText = scanned.find((f) => f.rel === moduleFile)?.text ?? (await gradleText(files, moduleFile))!; // the scan leaves some folders out
  const dialect = dialectOf(moduleFile);
  const pluginLine = dialect === 'kotlin' ? `id("agency.izzy.ds.android")` : `id 'agency.izzy.ds.android'`;
  const moduleTokens = lexOrRefuse(moduleFile, moduleText, `in ${moduleFile}, add \`${pluginLine}\` to the plugins block, an \`izzyDs { }\` block and an \`androidTestImplementation(platform(<your Compose BOM>))\` line.`);
  const moduleScan = { rel: moduleFile, ...scanTokens(moduleFile, moduleTokens, scan.libs) };

  // the variant: proved from the module's file, or named by the option
  let variant = opts.variant;
  const variantNext: string[] = [];
  const shaping = VARIANT_SHAPERS.flatMap((name) => mentions(moduleTokens, name).map((k) => ({ name, line: moduleTokens[k]!.line })));
  // review codex-1 #3: "debug" is printed only where the build file shapes no variant, as the install then proves it
  const chooseVariant = yours('variant', 'variant', `the debug variant of ${module} as Gradle lists it (debug, or <flavour>Debug for an app with flavours)`);
  if (Object.hasOwn(raw, 'variant')) {
    if (variant !== 'debug' && !/^[a-z][A-Za-z0-9]*Debug$/.test(variant)) {
      throw new AndroidInstallError(moduleFile, `platforms.android.options.variant ${JSON.stringify(variant)} is not a debug variant: the kit's gallery, and the checks, run on "debug" or a flavour's "<flavour>Debug".`, shaping.length === 0 ? { key: 'variant', example: 'debug' } : chooseVariant);
    }
  } else {
    if (shaping.length > 0) {
      throw new AndroidInstallError(moduleFile, (d) => `${moduleFile}, line ${shaping[0]!.line} uses ${shaping[0]!.name}, which may add flavors, move the tests to another build type or turn variants off, so izzy-ds cannot tell which variant the checks run on. Set platforms.android.options.variant${inConfig(d)} (for example "debug" or "freeDebug").`, chooseVariant);
    }
    variant = 'debug';
  }
  const cap = `${variant[0]!.toUpperCase()}${variant.slice(1)}`;
  const unknown = [...moduleScan.pluginIds.filter((p) => !KNOWN_PLUGIN.test(p.id)).map((p) => `${p.id} (line ${p.line})`), ...moduleScan.unresolved.map((u) => `${u.expr} (line ${u.line})`)];
  if (unknown.length > 0) {
    variantNext.push(`${moduleFile} applies ${unknown.join(', ')}, which izzy-ds cannot read: it may add flavors, change the tests' build type or turn variants off. Run \`${gradleCmd} ${module}:tasks --all\` in ${gradleRoot} and check that test${cap}UnitTest and connected${cap}AndroidTest are listed; otherwise set platforms.android.options.variant in .izzy-ds/config.json.`);
  }
  const sourceSets = ['main', 'debug'];
  if (variant !== 'debug') {
    const flavors = variant.slice(0, -'Debug'.length);
    sourceSets.push(flavors, variant);
    if (/[A-Z]/.test(flavors)) {
      variantNext.push(`the variant ${variant} combines flavors izzy-ds cannot split into single names, so the source globs hold src/${flavors} and src/${variant} but not each flavor's own folder. Add ${globDir}/src/<flavor>/**/*.kt for each of them to platforms.android.source in .izzy-ds/config.json.`);
    }
  }

  // the module's edit, then what Gradle would refuse, then the versions
  const rel = moduleDir === '.' ? '.' : path.posix.relative(moduleDir, '.') || '.';
  const dist = androidDistDir(config);
  const at = (p: string) => path.posix.join(rel, p);
  const plan = planModule({
    file: moduleFile,
    text: moduleText,
    tokens: moduleTokens,
    libs: scan.libs?.catalog ?? null,
    izzyDs: { tokensDir: at(`${dist}/kotlin`), renderMatrix: at(`${dist}/izzy-ds-render-matrix.json`), packageDir: at(config.packageDir) },
  });
  const kitProblem = kitMentionProblem(scanned, moduleFile, moduleDir, gradleRoot, { k: plan.kitOwnToken }, hiddenProjects === null ? inside : hiddenProjects.map((h) => h.gap));
  if (kitProblem !== null) throw kitProblem;
  const compatRoborazzi = compat.tools.roborazzi;
  if (compatRoborazzi === undefined) throw new Error('compat.json has no roborazzi entry');
  // a project inside the module that the settings name outside an include may be moved: izzy-ds does not follow it
  // (no model of Gradle), and does not read the file at its default folder as its own; a `next` line says what to check
  const movedBelow = [...membership.named].filter(([q]) => q.startsWith(`${module}:`));
  const isMoved = (p: string) => movedBelow.some(([q]) => p === q || p.startsWith(`${q}:`));
  const movedDirs = movedBelow.map(([q]) => join(gradleRoot, q.slice(1).split(':').join('/')));
  const descendants =
    membership.modules !== null
      ? [...membership.modules].filter(([p]) => p.startsWith(`${module}:`) && !isMoved(p)).map(([, dir]) => buildFileIn(scanned, dir)).filter((f) => f !== undefined)
      : scanned.filter((f) => f.rel.startsWith(`${moduleDir}/`) && f.rel !== moduleFile && /(^|\/)build\.gradle(\.kts)?$/.test(f.rel) && !movedDirs.some((d) => f.rel.startsWith(`${d}/`)));
  const movedNext = movedBelow.map(
    ([q, line]) =>
      `${settingsFile}, line ${line} names ${q}, a project inside ${module}, outside an include, so it may move that project's folder or build file: izzy-ds did not look for a Roborazzi with a version of its own in that project's build file. ` +
      `If it asks for one, Gradle fails when it configures the build ("Error resolving plugin [id: '${ROBORAZZI_ID}', version: '…'] > … the plugin is already on the classpath with an unknown version"), because the kit applied to ${module} brings Roborazzi ${compatRoborazzi}: drop the version from that request.`,
  );
  const pluginsAt = blocksNamed(moduleTokens, 'plugins').find((b) => b.topLevel);
  const underModule = roborazziUnderModule(descendants, moduleFile, plan.kitOwnToken !== null ? moduleTokens[plan.kitOwnToken]!.line : (pluginsAt === undefined ? 1 : moduleTokens[pluginsAt.nameAt]!.line), compatRoborazzi);
  if (underModule !== null) throw underModule;
  // none found is no answer where one of them could not be read
  const hiddenBelow =
    hiddenProjects === null
      ? inside.find((g) => g.path.startsWith(`${moduleDir}/`) && !movedDirs.some((d) => within(g.path, d)))
      : hiddenProjects.find((h) => h.module.startsWith(`${module}:`) && !isMoved(h.module))?.gap;
  if (hiddenBelow !== undefined && hiddenProjects === null) {
    // the settings are why this folder counts, and a folder that must stay closed leaves them as the way on
    throw new AndroidInstallError(hiddenBelow.path, withHint(
      `${gapProblem(hiddenBelow)}, so izzy-ds can't rule out a project in it, inside ${module}, that asks for Roborazzi with a version of its own, which Gradle refuses beside the kit: ${membership.unread}`,
      `${gapRemedy(hiddenBelow)}, or write each include in ${settingsFile} as a literal project path (include(":app")), then plan again`,
    ));
  }
  if (hiddenBelow !== undefined) throw unlisted(hiddenBelow, `izzy-ds can't tell whether a project in it, inside ${module}, asks for Roborazzi with a version of its own, which Gradle refuses beside the kit`);
  const rootBuild = buildFileIn(scanned, gradleRoot);
  const pm = blocksNamed(settingsTokens, 'pluginManagement').find((b) => b.topLevel);
  const settingsScan = scanTokens(settingsFile, settingsTokens, scan.libs);
  const inPm = (k: number) => pm !== undefined && k > pm.open && k < pm.close;
  // pluginManagement { plugins { } }: a version there is a default, which counts only for a request of that plugin
  // that has no version of its own
  const pmPlugins = pm === undefined ? [] : blocksNamed(settingsTokens, 'plugins').filter((b) => b.open > pm.open && b.close < pm.close);
  const isDefault = (k: number) => pmPlugins.some((b) => k > b.open && k < b.close);
  const defaults = settingsScan.requests.filter((r) => inPm(r.k) && isDefault(r.k) && r.version !== null);
  const withDefault = (r: Request): Request => {
    if (r.version !== null) return r;
    const d = defaults.find((x) => x.id === r.id);
    return d === undefined ? r : { ...r, version: d.version };
  };
  const versions = versionProblems(
    {
      module,
      gradleRoot,
      files: [moduleFile, ...(rootBuild === undefined ? [] : [rootBuild.rel]), settingsFile],
      gradle: gradleCmd,
      buildSrc: hasBuildSrc,
      requests: [...[...moduleScan.requests, ...(rootBuild?.requests ?? [])].map(withDefault), ...settingsScan.requests.filter((r) => inPm(r.k) && !isDefault(r.k))],
      unread: rootBuild !== undefined && rootBuild.lexError !== null ? [rootBuild] : [],
      unresolved: [...moduleScan.unresolved, ...(rootBuild?.unresolved ?? []), ...settingsScan.unresolved.filter((u) => pm !== undefined && u.line >= settingsTokens[pm.open]!.line && u.line <= settingsTokens[pm.close]!.line)],
      moduleRoborazzi: moduleScan.requests.some((r) => r.kind === 'roborazzi'),
    },
    compatRoborazzi,
  );
  if (versions.refuse !== null) throw versions.refuse;
  const settingsPlan: Planned | null = planSettings(settingsFile, settingsText, settingsTokens, kitRel);
  const { namespace } = namespaceOf(moduleFile, moduleTokens, '');

  const steps: PlanStep[] = [];
  const galleryNext: string[] = [];
  // 1. the kit's files
  const catalogPath = `${KIT_DIR_REL}/gradle/libs.versions.toml`;
  const kitList = await kitFiles(kitDir);
  for (const f of kitList) {
    if (`${KIT_DIR_REL}/${f}` === catalogPath) continue; // rendered below, from compat.json
    const contents = await readTextSafe(kitDir, f);
    steps.push({ kind: 'create', path: `${KIT_DIR_REL}/${f}`, contents, owner: 'kit', source: `native-dist/android/kit/${f}` });
  }
  steps.push({ kind: 'create', path: catalogPath, contents: renderKitCatalog(compat), owner: 'kit' });
  // 2, 3. the project's own files
  if (settingsPlan !== null) steps.push({ kind: 'integrate', path: settingsFile, before: settingsText, after: settingsPlan.after, description: `Include the kit's Gradle build in ${settingsFile}, so the module can apply its plugin` });
  if (plan.planned !== null) steps.push({ kind: 'integrate', path: moduleFile, before: moduleText, after: plan.planned.after, description: `Apply the kit's plugin in ${moduleFile} and configure it (izzyDs), with the app's Compose BOM for the instrumented tests` });
  // 4. the debug manifest and the gallery object
  const manifestFile = join(moduleDir, 'src/debug/AndroidManifest.xml');
  const manifest = planManifest(manifestFile, await files.text(manifestFile), `${namespace}.izzyds.AppGallery`);
  if (manifest.step !== null) steps.push(manifest.step);
  // the gallery object: the class the manifest names, created only where the module's sources declare it nowhere
  const gallery = manifest.gallery;
  const segments = gallery.split('.');
  const valid = segments.length > 1 && segments.every((s) => {
    try {
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && kotlinIdentifier(s) !== '';
    } catch {
      return false;
    }
  });
  if (!valid) throw new AndroidInstallError(manifestFile, `${manifestFile}: the izzyds.gallery meta-data names ${JSON.stringify(gallery)}, which is not a class name in a package. Write the gallery object's full name there (for example ${namespace}.izzyds.AppGallery).`);
  const { found, unread: unlexed, gaps: hidden } = await declarationsOf(files, moduleDir, gallery, sourceSets);
  const galleryFile = join(moduleDir, `src/debug/kotlin/${segments.join('/')}.kt`);
  if (found.length === 0 && unlexed.length === 0 && hidden.length === 0) {
    steps.push({ kind: 'create', path: galleryFile, contents: galleryObject(segments.slice(0, -1).join('.'), segments.at(-1)!), owner: 'project' });
  } else if (found.length === 0) {
    if (unlexed.length > 0) galleryNext.push(`${unlexed.join(', ')} ${unlexed.length === 1 ? 'mentions' : 'mention'} ${segments.at(-1)} but izzy-ds could not read ${unlexed.length === 1 ? 'it' : 'them'} for certain, so it created no gallery object. If none declares ${gallery}, create it in ${galleryFile} (an object implementing agency.izzy.ds.kit.DsGallery).`);
  }
  const galleryGaps = gapsOnce(hidden).map((gap): InstallGap => ({
    gap,
    so: `izzy-ds can't tell whether ${gallery}${found.length === 0 ? ' is declared there and created no gallery object' : `, which it found in ${found.join(' and ')}, is declared there too`}`,
  }));
  // 5. the workflow
  steps.push({ kind: 'create', path: ANDROID_WORKFLOW_PATH, contents: renderAndroidWorkflow(ctx.packageManager, config.packageDir, CI_RENDERED_SOURCES.every((f) => kitList.includes(f)), opts.gradleCache), owner: 'kit' });

  const m = globDir;
  const existing = config.platforms.android;
  const union = (prior: string[] | undefined, added: string[]) => [...new Set([...(prior ?? []), ...added])];
  // Review F5: a source or translations list the project wrote stays exactly as it is (on init, adopt and update), as iOS
  // keeps them. An empty or absent one is filled: the config cannot tell an explicitly empty list from an absent one (both
  // parse to []), and an empty list checks nothing. The fill is the app module's globs plus every module of this build
  // under the Gradle root (a feature module's screens, build logic too), never a second app outside it; the module folder
  // holds the Gradle root, so its glob prefix exists. The module-wide layout glob covers the app's own layouts.
  const buildGlob = (rest: string) => (gradleRoot === '.' ? `**/${rest}` : `${literalGlobPrefix(gradleRoot)!}/**/${rest}`);
  const written = (prior: string[] | undefined, fill: string[]) => ((prior ?? []).length > 0 ? prior! : fill);
  // a JDK path in the shared config: the CI runner (the workflow sets up Temurin 21) has none there
  const javaNext =
    typeof raw.javaHome === 'string'
      ? [`platforms.android.options.javaHome is ${JSON.stringify(raw.javaHome)} in .izzy-ds/config.json, which every machine shares: the CI runner has no JDK at that path (the workflow sets up Temurin 21), so the checks fail there. Remove javaHome from the config and set IZZY_DS_JAVA_HOME (or JAVA_HOME) to that JDK on your own machine instead.`]
      : [];
  // what the app itself must have, never a refusal: right-to-left support, Material 3 and the kit's Compose (issues #170, #161, #211)
  // read as the build file is once this plan is applied, which is when a next line is read: with the BOM the plan gives the instrumented tests
  const after = plan.planned === null ? { moduleText, moduleTokens } : { moduleText: plan.planned.after, moduleTokens: lexGradle(plan.planned.after, dialect) };
  const needsNext = (await appNeeds(files, { module, gradleRoot, moduleDir, moduleFile, ...after, variant, libs: scan.libs, libsUnread: libsUnreadable(settingsFile, settingsTokens), wired: true }, 'install')).map((n) => n.message);
  // what could not be looked at, one meaning for each folder: the later of two is the more specific. One that may hold another Gradle root, or another
  // app module, than the one taken says so and names the option that chooses (as iOS does, issue #121)
  const blocked = (hiddenProjects ?? []).map((h) => h.gap);
  const notRead: InstallGap[] = [
    ...gapsOnce(outside).map((gap): InstallGap => ({
      gap,
      so: `izzy-ds took ${gradleRoot === '.' ? 'the Gradle project in the repository root' : `${gradleRoot} as the Gradle root`}, and another may be in that folder`,
      if: { there: "the app's project", then: 'set platforms.android.options.gradleRoot to it' },
    })),
    ...gapsOnce([...inside, ...blocked]).map((gap): InstallGap =>
      Object.hasOwn(raw, 'module') || !blocked.some((b) => b.path === gap.path)
        ? { gap, so: 'izzy-ds did not read the Gradle files there' }
        : { gap, so: `izzy-ds took ${module} as the app module, and another may be in that folder`, if: { there: 'the app', then: 'set platforms.android.options.module to its module' } }),
    ...galleryGaps,
  ];
  const unread = [...new Map(notRead.map((n) => [n.gap.path, n])).values()];
  const next = [...needsNext, ...versions.next, ...movedNext, ...variantNext, ...plan.next, ...galleryNext, ...javaNext];
  steps.push({
    kind: 'set-platform-config',
    platform: 'android',
    patch: {
      source: written(existing?.source, [`${m}/src/{${sourceSets.join(',')}}/**/*.kt`, buildGlob('src/main/res/layout*/**/*.xml'), buildGlob('src/main/**/*.kt')]),
      generated: union(existing?.generated, [`${dist}/**`]),
      components: union(existing?.components, [`${m}/src/main/**/ui/components/*.kt`]),
      galleries: union(existing?.galleries, [`${m}/src/debug/kotlin/**/<component>Previews.kt`, `${m}/src/test/screenshots/**`]),
      translations: written(existing?.translations, [`${m}/src/main/res/values*/strings*.xml`, buildGlob('src/main/res/values*/strings.xml')]),
      options: { ...(existing?.options ?? {}), gradleRoot, module, variant },
    },
    ...(unread.length > 0 ? { unread } : {}),
    ...(next.length > 0 ? { next } : {}),
  });
  steps.push({ kind: 'run', command: ['izzy-ds', 'tools', 'fetch', 'android'], description: "Fetch the checks' Android tools (detekt and its rule sets) into the izzy-ds cache" });
  const ignore = { path: '.gitignore', marker: 'izzy-ds-android', block: '.izzy-ds/android/build/\n.izzy-ds/android/.gradle/\n.izzy-ds/android/.kotlin/' };
  if (!holdsBlock((await files.text(ignore.path)) ?? '', ignore)) steps.push({ kind: 'managed-block', ...ignore });

  for (const s of steps) {
    if (!('path' in s)) continue;
    if (!isRepoPath(s.path)) throw new Error(`Android install path ${s.path} is not repo-relative POSIX`);
    await refuseLinks(root, s.path);
  }
  return steps;
}
