// The iOS install steps (Plan 5 Task 10): what `init` and `adopt` plan for an Xcode project. deriveIosConfig reads the
// project file through the kit's own reader (pbxproj.ts) and spawns nothing; iosInstallSteps returns the steps in the
// plan's order 0-9, and leaves out every step whose result is already on disk, so a second plan holds only the `run`
// steps. Every refusal is an IosInstallError naming the file or the option to set by hand.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { isDeepStrictEqual } from 'node:util';
import { isMap, parseAllDocuments } from 'yaml';
import type { Config, PlatformConfig } from '../../../core/config.js';
import { gapRemedy } from '../../../check/gaps.js';
import { withHint } from '../../../check/hints.js';
import { gapProblem, literalGlobPrefix, walkRepo, type RepoGap } from '../../../core/glob.js';
import { invisibleCodePoint } from '../../../core/invisible.js';
import { loadNativeManifest } from '../../../core/native.js';
import { readBytesCapped, readBytesSafe, resolveInside, sha256 } from '../../../core/safe-fs.js';
import type { InstallContext, PlanStep } from '../../../core/seams.js';
import { upsertBlock } from '../../../lifecycle/plan/blocks.js';
import type { IosDeps } from '../deps.js';
import { DEFAULT_TEST_KIT, iosOptionsSchema, operand, type IosOptions } from '../options.js';
import { NEVER_SOURCE_DIRS } from '../source/files.js';
import { MAX_SWIFT_BYTES } from '../source/inputs.js';
import { swiftlintConfigYaml, swiftlintSeverity } from '../source/swiftlint-config.js';
import { catalogFiles, catalogNext } from '../catalog/gate.js';
import { IosToolError, resolveDeveloperDir } from '../toolchain.js';
import { iosDistDir, resolveIosBrand, tokensPackageDir } from '../tokens/meta.js';
import { BY_HAND, entryEdit, refuseLinks } from './entry.js';
import { IosInstallError } from './error.js';
import { yours, type RefusedOption } from '../../../core/option-refusal.js';
import { declaresRegistry, REGISTRY } from './registry.js';
import { debugSettings, groupPaths, idList, integrateXcodeProject, iosAppTargets, manualStepsUnread, readPbx, resolveAppTarget, str, syncedMembership, type Pbx } from './pbxproj.js';
import type { PlistDict } from './plist.js';
import { galleryStatesSwift, IOS_WORKFLOW_PATH, iosWorkflowYaml, projectSwiftlintYaml, TOOLS_PACKAGE_DIR, toolsPackageSwift, type CheckedFiles } from './templates.js';

const OPT = 'platforms.ios.options';
const MAX_PBXPROJ_BYTES = 64 * 1024 * 1024; // as the String Catalog gate reads a project file (catalog/gate.ts)
const MAX_TEXT_BYTES = 16 * 1024 * 1024; // a .swiftlint.yml, a .gitignore, a kit file the steps compare
const SKIP = ['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'Carthage', '.git'];
const KIT_PREFIX = 'native-dist/ios/IzzyDSTestKit/';
const KIT_SWIFTLINT = '.izzy-ds/ios/swiftlint.yml';
const STATES_FILE = 'IzzyGalleryStates.swift';
const DESTINATION = 'generic/platform=iOS Simulator';

type DerivedKeys = Pick<IosOptions, 'project' | 'scheme' | 'appTarget' | 'bundleId' | 'catalogBuilds' | 'snapshots'>;

// Review codex-1 #4: what the developer puts in place of each placeholder a retry prints, for the options a refusal names
const PROJECT_OPTION = yours('project', 'path', "the path of the app's Xcode project inside the repository", '.xcodeproj');
const CHOOSE: Record<string, RefusedOption> = {
  project: PROJECT_OPTION,
  workspace: yours('workspace', 'workspace', "the path of the app's Xcode workspace inside the repository"),
  scheme: yours('scheme', 'scheme', "the name of a shared scheme that builds the app's target"),
  appTarget: yours('appTarget', 'target', "the name of the app's iOS application target"),
  bundleId: yours('bundleId', 'bundle-id', "the app's bundle identifier, reverse-DNS (letters, digits and \"-\" between dots)"),
  snapshots: yours('snapshots', 'folder', 'the folder in the repository that holds the reference images'),
};
type Patch = Extract<PlanStep, { kind: 'set-platform-config' }>['patch'];
type ListKey = 'source' | 'generated' | 'galleries' | 'translations';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
const under = (dir: string, rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);

/** A repository file's text, or null when there is none. Too large or not UTF-8 → IosInstallError naming it. */
async function readText(root: string, rel: string, maxBytes: number, advice: string): Promise<string | null> {
  let got: { bytes: Uint8Array; tooLarge: boolean };
  try {
    got = await readBytesCapped(root, rel, maxBytes);
  } catch (err) {
    if (isMissing(err)) return null;
    throw new IosInstallError(rel, `can't be read (${(err as Error).message}); ${advice}`);
  }
  if (got.tooLarge) throw new IosInstallError(rel, `is larger than ${maxBytes / 1024 / 1024} MiB; ${advice}`);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(got.bytes);
  } catch {
    throw new IosInstallError(rel, `is not UTF-8 text; ${advice}`);
  }
}

/** The Xcode projects outside SKIP, and where the search could not look (issue #121). */
async function findProjects(root: string): Promise<{ projects: string[]; gaps: RepoGap[] }> {
  const { files, links, gaps } = await walkRepo(root, ['**/*.xcodeproj', '**/*.xcodeproj/project.pbxproj'], [], { skipNames: SKIP });
  if (links.length > 0) throw new IosInstallError(links[0], `is a link; izzy-ds reads only a project inside the repository that is not reached through a link: set ${OPT}.project to the app's project`, PROJECT_OPTION);
  return { projects: files.filter((f) => f.endsWith('.xcodeproj/project.pbxproj')).map((f) => f.slice(0, -'/project.pbxproj'.length)), gaps };
}

async function readProject(root: string, project: string, byHand: string): Promise<Pbx> {
  const advice = `set ${OPT}.project to the app's project inside the repository`;
  await refuseLinks(root, `${project}/project.pbxproj`, advice);
  const file = `${project}/project.pbxproj`;
  const text = await readText(root, file, MAX_PBXPROJ_BYTES, advice);
  if (text === null) throw new IosInstallError(file, `is missing; ${advice}`, PROJECT_OPTION); // review codex-1 #7
  try {
    return readPbx(text, file);
  } catch (err) {
    // review L01: a file that does not parse gets the way back and the way on, as the edit's own refusals do
    if (!(err instanceof IosInstallError)) throw err;
    throw new IosInstallError(file, `${err.reason}: repair the file first if it is damaged (a merge that left its conflict markers in it is the ` +
      `ordinary cause), then plan again; or ${byHand}`);
  }
}

/**
 * A folder path as a config glob that matches only it (review H13), by the one rule src/core/glob.ts holds
 * (`literalGlobPrefix`). A name a glob can't hold literally is refused, naming the keys to set by hand.
 */
function globLiteral(dir: string): string {
  const glob = literalGlobPrefix(dir);
  if (glob === null) {
    throw new IosInstallError(undefined, `the folder ${JSON.stringify(dir)} has a name a config glob can't hold literally ({, }, \\, a leading !, a trailing , or |, .. or a control character): set platforms.ios.source, galleries and translations by hand, or rename the folder`);
  }
  return glob;
}

/** Every Swift file below a literal repo folder (review H13: a folder name is never a glob); links are not followed. */
async function swiftFilesUnder(root: string, dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 64) return;
    let entries: Dirent[];
    try {
      entries = await readdir(await resolveInside(root, rel), { withFileTypes: true });
    } catch (err) {
      if (isMissing(err)) return;
      throw new IosInstallError(rel, `can't be read (${(err as Error).message}); in the app's entry file, ${BY_HAND}`);
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const child = rel === '.' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory() && !SKIP.includes(e.name)) await walk(child, depth + 1);
      else if (e.isFile() && e.name.endsWith('.swift')) out.push(child);
    }
  };
  await walk(dir, 0);
  return out;
}

/**
 * The app target's entry file (the one Swift file holding `@main`, found through its synchronized groups and its Sources
 * phase), and the target's Swift files whose text holds IzzyGalleryStates (review H18). That text search only chooses
 * which files the Swift checker is asked about (review L02): a file without the name surely declares no registry.
 */
async function entryFileOf(root: string, pbx: Pbx, targetId: string, target: PlistDict, appTarget: string, projectDir: string): Promise<{ entryFile: string; registryMentions: string[] }> {
  const paths = groupPaths(pbx, projectDir);
  const synced = idList(target, 'fileSystemSynchronizedGroups').flatMap((g) => paths.get(g) ?? []);
  const uncertain = new Map<string, string>();
  const swift = new Set<string>();
  const found = new Set<string>();
  for (const dir of synced) for (const f of await swiftFilesUnder(root, dir)) found.add(f);
  for (const f of found) {
    const m = syncedMembership(pbx, targetId, paths, f); // review H07: the folder's exceptions decide
    if (m.kind === 'uncertain') uncertain.set(f, m.why);
    if (m.kind === 'member' || m.kind === 'uncertain') swift.add(f);
  }
  for (const phase of idList(target, 'buildPhases').map((id) => pbx.byId.get(id))) {
    if (str(phase, 'isa') !== 'PBXSourcesBuildPhase') continue;
    for (const bf of idList(phase, 'files')) {
      const p = paths.get(str(pbx.byId.get(bf), 'fileRef') ?? '');
      if (p?.endsWith('.swift')) swift.add(p);
    }
  }
  const mains: string[] = [];
  const registryMentions: string[] = [];
  for (const file of [...swift].sort()) {
    const text = await readText(root, file, MAX_SWIFT_BYTES, `if it is the app's entry file, ${BY_HAND}`);
    if (text?.includes('@main')) mains.push(file);
    if (text?.includes(REGISTRY)) registryMentions.push(file);
  }
  const unsure = mains.find((f) => uncertain.has(f));
  if (unsure !== undefined) {
    throw new IosInstallError(unsure, `holds @main, but whether the target ${appTarget} compiles it is uncertain (${uncertain.get(unsure)}), so izzy-ds can't tell the app's entry file; in it, ${BY_HAND}`);
  }
  if (mains.length === 1) return { entryFile: mains[0]!, registryMentions };
  const what = mains.length === 0 ? 'no Swift file holding @main' : `several Swift files holding @main (${mains.join(', ')})`;
  throw new IosInstallError(undefined, `the target ${appTarget} of ${pbx.file} has ${what}, so izzy-ds can't tell the app's entry file; in it, ${BY_HAND}`);
}

// Issue #143: the shared schemes are read whether or not platforms.ios.options.scheme is set (a set scheme is checked
// against them too), so a scheme file izzy-ds can't read is never settled by that option
const SCHEME_FILES = `izzy-ds reads every shared scheme of the project, with ${OPT}.scheme set or not`;
const SCHEME_PARSER = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false, isArray: (name) => name === 'BuildActionEntry' });

/**
 * The project's shared schemes (`xcshareddata/xcschemes/*.xcscheme`, review H16), each with the ids of the targets of
 * this project its build action builds. A scheme file that does not read is an IosInstallError naming it.
 */
async function sharedSchemes(root: string, project: string): Promise<{ name: string; builds: Set<string> }[]> {
  const dir = `${project}/xcshareddata/xcschemes`;
  let names: string[];
  try {
    names = (await readdir(await resolveInside(root, dir), { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith('.xcscheme')).map((e) => e.name).sort();
  } catch (err) {
    if (isMissing(err)) return [];
    throw new IosInstallError(dir, `can't be read (${(err as Error).message}); make it readable, then plan again: ${SCHEME_FILES}`);
  }
  const container = `container:${path.posix.basename(project)}`;
  const out: { name: string; builds: Set<string> }[] = [];
  for (const file of names) {
    const rel = `${dir}/${file}`;
    const text = await readText(root, rel, MAX_TEXT_BYTES, `repair it in Xcode or remove it, then plan again: ${SCHEME_FILES}`);
    const unreadable = (why: string) => new IosInstallError(rel, `is not a scheme izzy-ds can read (${why}); repair it in Xcode or remove it, then plan again: ${SCHEME_FILES}`);
    // Review L08: the parser takes XML its validator refuses (a scheme cut short in a merge parses to one that builds
    // nothing), so the file is validated, and must hold a Scheme element, before its build entries are read
    const valid = XMLValidator.validate(text ?? '');
    if (valid !== true) throw unreadable(`${valid.err.msg} at line ${valid.err.line}`);
    let doc: { Scheme?: { BuildAction?: { BuildActionEntries?: { BuildActionEntry?: { BuildableReference?: Record<string, string> }[] } } } };
    try {
      doc = SCHEME_PARSER.parse(text ?? '') as typeof doc;
    } catch (err) {
      throw unreadable((err as Error).message);
    }
    if (doc.Scheme === undefined) throw unreadable('it holds no Scheme element');
    const builds = new Set<string>();
    for (const entry of doc.Scheme?.BuildAction?.BuildActionEntries?.BuildActionEntry ?? []) {
      const ref = entry.BuildableReference;
      if (ref?.ReferencedContainer === container && typeof ref.BlueprintIdentifier === 'string') builds.add(ref.BlueprintIdentifier);
    }
    out.push({ name: file.slice(0, -'.xcscheme'.length), builds });
  }
  return out;
}

// "by hand" is the config's to edit: a first setup has none yet, and planSetup prints the command with --option (issue #143)
// `option` is a value verified for this project, or the developer's to choose (review codex-1 #4)
const refuse = (why: string, option: RefusedOption) => new IosInstallError(undefined, (d) => `${why}: set ${OPT}.${option.key}${d ? ' by hand' : ''}`, option);
const verified = (key: string, example: string): RefusedOption => ({ key, example });
/**
 * Review L05: the names the plan's xcodebuild command carries (the project, the workspace, the scheme) hold no character a
 * reader can't see or tell from a space, so the developer reads the command they approve; the run allowlist refuses them
 * too. Refused before the plan, with the way out.
 */
function refuseInvisible(key: 'project' | 'workspace' | 'scheme', value: string | undefined): void {
  const code = value === undefined ? undefined : invisibleCodePoint(value);
  if (code === undefined) return;
  const fix = key === 'scheme' ? 'rename the scheme in Xcode' : `rename the ${key} (or the folder that holds it)`;
  throw new IosInstallError(undefined, `the ${key} ${JSON.stringify(value)} holds ${code}, a character a reader can't see or tell from a space: ` +
    `${fix}, or set ${OPT}.${key} to a name without it, then plan again`, CHOOSE[key]);
}

/**
 * The config of an iOS app, read-only and without spawning anything. `options` holds the derived keys (or, when
 * `current.options` is valid, those keys as the config holds them), never iosOptionsSchema's defaults. `patch` holds
 * the list keys empty in `current` (never `components`) and, only when `current.options` fails the schema, the options
 * merged as `{ ...derived, ...current.options }`. Values the config already sets are used in place of derived ones.
 */
export async function deriveIosConfig(root: string, config: Pick<Config, 'role'>, current: PlatformConfig | undefined, deps: IosDeps): Promise<{
  options: IosOptions; appTargetId: string; entryFile: string; registryMentions: string[]; patch: Patch; unsearched: RepoGap[]; next: string[];
}> {
  void deps; // spawns nothing: the checker is asked only by the entry step
  const given = isObj(current?.options) ? current.options : {};
  const text = (k: string) => (typeof given[k] === 'string' ? (given[k] as string) : undefined);
  const valid = iosOptionsSchema.safeParse(current?.options).success;
  const unreadByHand = manualStepsUnread(text('testKit') ?? DEFAULT_TEST_KIT, iosDistDir(config), STATES_FILE);
  refuseInvisible('workspace', text('workspace'));

  let project = text('project');
  // where the search for the project could not look: it goes on when it found one, and allSteps says each place
  let unsearched: RepoGap[] = [];
  if (project === undefined) {
    const { projects, gaps } = await findProjects(root);
    const found: { project: string; pbx: Pbx }[] = [];
    for (const p of projects) {
      const pbx = await readProject(root, p, unreadByHand);
      if (iosAppTargets(pbx).length > 0) found.push({ project: p, pbx });
    }
    const elsewhere = gaps.length === 0 ? '' : `, and izzy-ds could not look everywhere (${gaps.map((g) => `${gapProblem(g)}: ${gapRemedy(g)}`).join('; ')})`;
    if (found.length === 0) {
      throw refuse(gaps.length === 0 ? 'no Xcode project outside .izzy-ds, Pods, node_modules and .build has an iOS application target' : `no Xcode project with an iOS application target was found${elsewhere}`, PROJECT_OPTION);
    }
    if (found.length > 1) throw refuse(`several Xcode projects have an iOS application target (${found.map((f) => f.project).join(', ')})${elsewhere}`, verified('project', found[0]!.project));
    unsearched = gaps;
    project = found[0]!.project;
  }
  refuseInvisible('project', project);
  const pbx = await readProject(root, project, unreadByHand);
  const { id: appTargetId, name: appTarget, target } = resolveAppTarget(pbx, text('appTarget'));

  // The scheme (review H16): the one shared scheme that builds the app target, else the target's name (Xcode makes that
  // scheme itself); a supplied one passes the same checks.
  const schemes = await sharedSchemes(root, project);
  const building = schemes.filter((sc) => sc.builds.has(appTargetId)).map((sc) => sc.name);
  let scheme = text('scheme');
  // a scheme that builds the target, or one the developer makes: no shared scheme does
  const buildingScheme = building.length > 0 ? verified('scheme', building[0]!) : yours('scheme', 'scheme', `the name of a shared scheme of ${project} that builds the target ${appTarget} (make one in Xcode's Manage Schemes, with Shared ticked, if none does)`);
  if (scheme === undefined) {
    if (building.length > 1) throw refuse(`several shared schemes of ${project} build the target ${appTarget} (${building.join(', ')})`, buildingScheme);
    scheme = building[0] ?? appTarget;
    // review L07: the fallback is the scheme Xcode makes for the target, unless a shared scheme of that name builds another
    const taken = building.length === 0 ? schemes.find((sc) => sc.name === scheme) : undefined;
    if (taken !== undefined) {
      throw refuse(`no shared scheme of ${project} builds the target ${appTarget}, and the shared scheme ${JSON.stringify(scheme)} does not build the target ${appTarget}, so it is not the scheme Xcode would make for it`, buildingScheme);
    }
  } else {
    const named = schemes.find((sc) => sc.name === scheme);
    if (named !== undefined && !named.builds.has(appTargetId)) throw refuse(`the shared scheme ${JSON.stringify(scheme)} of ${project} does not build the target ${appTarget}`, buildingScheme);
  }
  refuseInvisible('scheme', scheme);
  if (!operand.safeParse(scheme).success) {
    throw refuse(`the scheme ${JSON.stringify(scheme)} can't be passed to xcodebuild (it starts with "-" or holds a control character)`, buildingScheme);
  }
  let bundleId = text('bundleId');
  if (bundleId === undefined) {
    const id = str(debugSettings(pbx, target), 'PRODUCT_BUNDLE_IDENTIFIER');
    if (id === undefined || id.includes('$(')) throw refuse(id === undefined ? `the target ${appTarget} has no Debug PRODUCT_BUNDLE_IDENTIFIER` : `the target ${appTarget}'s Debug PRODUCT_BUNDLE_IDENTIFIER ${JSON.stringify(id)} is built from a build setting`, CHOOSE.bundleId!);
    bundleId = id;
  }
  const projectDir = path.posix.dirname(project);
  const snapshots = text('snapshots') ?? under(projectDir, 'IzzyDSSnapshots');
  const catalogBuilds = Array.isArray(given.catalogBuilds) ? (given.catalogBuilds as IosOptions['catalogBuilds']) : [{ scheme, destination: DESTINATION }];
  const derived: DerivedKeys = { project, scheme, appTarget, bundleId, catalogBuilds, snapshots };

  const { entryFile, registryMentions } = await entryFileOf(root, pbx, appTargetId, target, appTarget, projectDir);
  const entryDir = path.posix.dirname(entryFile);
  // the app's code: its project's folder, and the local packages the project references outside it (review codex-1 R17)
  const codeGlobs = () => [projectDir, ...localPackageDirs(pbx, projectDir, [text('testKit') ?? DEFAULT_TEST_KIT, iosDistDir(config)])].map(globLiteral);
  // each default is derived, and its folders checked by globLiteral, only for a list the config leaves empty: a folder a
  // glob can't hold is refused only when its default is needed (review 2 S6)
  const lists: Record<ListKey, () => string[]> = {
    source: () => codeGlobs().map((g) => under(g, '**/*.swift')),
    generated: () => [`${iosDistDir(config)}/**`],
    galleries: () => {
      const entryGlob = globLiteral(entryDir);
      return [under(entryGlob, STATES_FILE), under(entryGlob, 'Gallery/<component>Gallery.swift'), `${globLiteral(snapshots)}/**`];
    },
    translations: () => codeGlobs().map((g) => under(g, '**/*.xcstrings')),
  };
  const patch: Patch = {};
  for (const k of ['source', 'generated', 'galleries', 'translations'] as const) if ((current?.[k] ?? []).length === 0) patch[k] = lists[k]();
  if (!valid) {
    const merged = { ...derived, ...given };
    const check = iosOptionsSchema.safeParse(merged);
    if (!check.success) {
      const issue = check.error.issues[0]!;
      // review codex-1 #7: a derived value the schema refuses is settled by giving that key, worded for a first setup too
      const option = issue.path.length === 1 ? CHOOSE[String(issue.path[0])] : undefined;
      throw new IosInstallError(undefined, (d) => `${OPT}.${issue.path.join('.')}: ${issue.message}; set it${d || option === undefined ? ' by hand' : ''}`, option);
    }
    patch.options = merged;
  }
  // a local package the project links by a folder reference (older Xcode: its product dependency names no package) isn't
  // read: the developer is told which, and where to add it, when the lists are filled here (R17)
  const byFolder = Object.keys(patch).includes('source') ? folderLinkedProducts(pbx) : [];
  const next = byFolder.length === 0 ? [] : [
    `${project} links ${byFolder.map((p) => JSON.stringify(p)).join(', ')} from local Swift packages by a folder reference, which izzy-ds doesn't read, so their files aren't checked: if they hold this app's code, add each package folder's \`<folder>/**/*.swift\` to platforms.ios.source and \`<folder>/**/*.xcstrings\` to platforms.ios.translations`,
  ];
  return { options: (valid ? given : derived) as IosOptions, appTargetId, entryFile, registryMentions, patch, unsearched, next };
}

/** The kit's test kit files, checked against the package's native manifest, each as [package path, text]. */
async function kitFiles(pkgRoot: string): Promise<[string, string][]> {
  const reinstall = 'reinstall izzy-ds';
  let manifest: { files: Record<string, string> };
  try {
    manifest = await loadNativeManifest(pkgRoot);
  } catch (err) {
    throw new IosInstallError(undefined, `the izzy-ds package's native manifest can't be used (${(err as Error).message}); ${reinstall}`);
  }
  const keys = Object.keys(manifest.files).filter((k) => k.startsWith(KIT_PREFIX)).sort();
  if (keys.length === 0) throw new IosInstallError(undefined, `the izzy-ds package holds no iOS test kit (no ${KIT_PREFIX} in its native manifest); ${reinstall}`);
  const out: [string, string][] = [];
  for (const key of keys) {
    const bytes = await readBytesSafe(pkgRoot, key).catch((err: unknown) => {
      throw new IosInstallError(key, `can't be read from the izzy-ds package (${(err as Error).message}); ${reinstall}`);
    });
    if (sha256(bytes) !== manifest.files[key]) throw new IosInstallError(key, `doesn't match the izzy-ds package's native manifest; ${reinstall}`);
    try {
      out.push([key, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)]);
    } catch {
      throw new IosInstallError(key, `is not text, and the test kit is copied as text; ${reinstall}`);
    }
  }
  return out;
}

/**
 * The step for the project's `.swiftlint.yml` (Plan 5 Task 10 step 4), or null when it already inherits the kit's.
 * Judged by its parsed form (review H17): the top-level `parent_config` value, quoted or not, decides "already
 * inheriting"; the line is added only to one block mapping, at the line of its first key, and only when the result
 * parses to the old document plus that one key. Anything else (a `---` marker, a flow mapping, several documents, a
 * parse error, a value that can't be built (review L09), another parent, `only_rules`) is the `create` that Plan 3 reports as
 * a collision; never overwritten.
 */
function projectSwiftlintStep(file: string, disk: string | null, parent: string): PlanStep | null {
  const collision: PlanStep = { kind: 'create', path: file, contents: projectSwiftlintYaml(parent), owner: 'project' };
  if (disk === null) return collision;
  const docs = parseAllDocuments(disk);
  if (!Array.isArray(docs) || docs.length > 1) return collision;
  const doc = docs[0];
  if (doc !== undefined && doc.errors.length > 0) return collision;
  // review L09: a document can parse and still not turn into a value (an alias whose anchor was renamed, too many
  // aliases): that is the collision too, before and after the edit
  const value = (d: (typeof docs)[number] | undefined): { ok: true; js: unknown } | { ok: false } => {
    try {
      return { ok: true, js: d?.toJS() ?? null };
    } catch {
      return { ok: false };
    }
  };
  const read = value(doc);
  if (!read.ok) return collision;
  const js = read.js;
  if (isObj(js) && js.parent_config === parent) return null;
  if (doc !== undefined && (doc.directives?.docStart || !(doc.contents === null || (isMap(doc.contents) && !doc.contents.flow)))) return collision;
  if (isObj(js) && ('parent_config' in js || 'only_rules' in js)) return collision;
  if (js !== null && !isObj(js)) return collision;
  const eol = disk.includes('\r\n') ? '\r\n' : '\n';
  const line = `parent_config: ${parent}`;
  const firstKey = doc !== undefined && isMap(doc.contents) ? (doc.contents.items[0]?.key as { range?: [number, number, number] } | null)?.range?.[0] : undefined;
  const at = firstKey === undefined ? disk.length : disk.lastIndexOf('\n', firstKey - 1) + 1;
  const sep = at === disk.length && disk !== '' && !disk.endsWith('\n') ? eol : '';
  const after = `${disk.slice(0, at)}${sep}${line}${eol}${disk.slice(at)}`;
  const again = parseAllDocuments(after);
  const reread = Array.isArray(again) && again.length === 1 && again[0]!.errors.length === 0 ? value(again[0]) : { ok: false as const };
  const ok = reread.ok && isDeepStrictEqual(reread.js, { ...(isObj(js) ? js : {}), parent_config: parent });
  if (!ok) return collision;
  return { kind: 'integrate', path: file, before: disk, after, description: `Inherit izzy-ds's SwiftLint rules in the Xcode build: add \`${line}\`` };
}

/** The kit's files that no project read decides, by path, in the plan's order. */
function ownKitSteps(config: Config): Map<string, PlanStep> {
  const kit = (p: string, contents: string): [string, PlanStep] => [p, { kind: 'create', path: p, contents, owner: 'kit' }];
  return new Map([kit(`${TOOLS_PACKAGE_DIR}/Package.swift`, toolsPackageSwift()), kit(KIT_SWIFTLINT, swiftlintConfigYaml(swiftlintSeverity(config.platforms.ios?.level ?? 'observe')))]);
}

/**
 * The product names the project links from a package it names no reference to (a local package by folder reference, as
 * Xcode before 15 linked one). Xcode 16 and later also leave the `package` key out of a product of a package that has an
 * XCLocalSwiftPackageReference (objectVersion 77 files), and so may the kit's own products once Xcode saves the project:
 * so a project holding any local package reference names none (localPackageDirs reads those; review codex-1 R17).
 */
function folderLinkedProducts(pbx: Pbx): string[] {
  const out: string[] = [];
  if ([...pbx.byId.values()].some((d) => str(d, 'isa') === 'XCLocalSwiftPackageReference')) return out;
  for (const d of pbx.byId.values()) {
    if (str(d, 'isa') !== 'XCSwiftPackageProductDependency' || str(d, 'package') !== undefined) continue;
    const name = str(d, 'productName');
    if (name !== undefined && !out.includes(name)) out.push(name);
  }
  return out.sort();
}

/**
 * The repo-relative folders of the local Swift packages the project references (its PBXProject's packageReferences of isa
 * XCLocalSwiftPackageReference; relativePath is relative to the project's folder) that lie outside the project's folder
 * and inside the repository, without the kit's own (`kitDirs`: the test kit, the tokens packages). Screens kept in such
 * a package (App/App.xcodeproj beside Packages/Feature) are the same app's code (review codex-1 R17).
 */
function localPackageDirs(pbx: Pbx, projectDir: string, kitDirs: readonly string[]): string[] {
  const within = (p: string, dir: string) => dir === '.' || p === dir || p.startsWith(`${dir}/`);
  const out: string[] = [];
  for (const id of idList(pbx.project, 'packageReferences')) {
    const ref = pbx.byId.get(id);
    const rel = str(ref, 'relativePath');
    if (str(ref, 'isa') !== 'XCLocalSwiftPackageReference' || rel === undefined) continue;
    const dir = path.posix.normalize(path.posix.join(projectDir, rel)).replace(/\/+$/, '');
    if (dir === '..' || dir.startsWith('../') || path.posix.isAbsolute(dir) || within(dir, projectDir)) continue;
    if (kitDirs.some((k) => within(dir, k)) || out.includes(dir)) continue;
    out.push(dir);
  }
  return out;
}

/**
 * The steps that install izzy-ds into an iOS app, in Plan 5 Task 10's order. With `ctx.only`, just the steps of those
 * paths (review codex-1 R16): when each is a kit file no project read decides (a level change keeps the SwiftLint config),
 * without the installer's other work, so no project read, no checker and no Xcode, on any host; else the whole plan's.
 */
export async function iosInstallSteps(ctx: InstallContext, deps: IosDeps): Promise<PlanStep[]> {
  if (ctx.only === undefined) return allSteps(ctx, deps);
  const wanted = new Set(ctx.only);
  const own = ownKitSteps(ctx.config);
  const steps = [...wanted].every((p) => own.has(p)) ? [...own.values()] : await allSteps(ctx, deps);
  return steps.filter((s) => 'path' in s && wanted.has(s.path));
}

/** What the check will find to launch a tool for, as its gate and its source stage look for it: the job's limit counts it. */
export async function checkedFiles(root: string, globs: { source: string[]; generated: string[]; translations: string[] }): Promise<CheckedFiles & { gaps: RepoGap[] }> {
  const { files: sources, gaps: unread } = await walkRepo(root, globs.source, globs.generated, { skipNames: NEVER_SOURCE_DIRS, keep: (f) => f.endsWith('.swift') });
  const catalogs = await catalogFiles(root, globs.translations);
  const gaps = [...unread, ...catalogs.gaps.filter((g) => !unread.some((o) => o.path === g.path))]; // each place once
  return { catalogs: catalogs.files.length, swiftFiles: sources.length, gaps };
}

async function allSteps(ctx: InstallContext, deps: IosDeps): Promise<PlanStep[]> {
  const { root, config } = ctx;
  const current = config.platforms.ios;
  const derived = await deriveIosConfig(root, config, current, deps);
  const options = iosOptionsSchema.parse(derived.patch.options ?? current?.options);
  const steps: PlanStep[] = [];
  const disk = (rel: string, advice = 'fix or remove it, then plan again') => readText(root, rel, MAX_TEXT_BYTES, advice);
  // review codex-1 R01: every kit file, also one whose bytes are already on disk, as the web and Android adapters return
  // them: the planner drops a create that changes nothing, and update deletes a manifest file no step creates
  const createKit = (rel: string, contents: string, source?: string) => {
    steps.push({ kind: 'create', path: rel, contents, owner: 'kit', ...(source === undefined ? {} : { source }) });
  };

  // what the check will find, for the CI job's limit (step 8): what could not be looked at is a next line
  const globs = (k: 'source' | 'generated' | 'translations') => ((current?.[k] ?? []).length > 0 ? current![k]! : derived.patch[k] ?? []);
  const files = await checkedFiles(root, { source: globs('source'), generated: globs('generated'), translations: globs('translations') });
  // 0. the config, and the next lines: last, the String Catalog gate's resolve for this Mac (#147), with its Xcode when
  // one is found (step 10 refuses a plan without one)
  const developerDir = deps.os === 'darwin' ? await resolveDeveloperDir(options, deps).catch((err: unknown) => {
    if (err instanceof IosToolError) return undefined;
    throw err;
  }) : undefined;
  // one line for each place, with both consequences where the search for the project and this count met it
  const uncounted = `the time limit of the CI job in ${IOS_WORKFLOW_PATH} does not count the files there`;
  const unsearched = derived.unsearched.map((g) => {
    const taken = `${gapProblem(g)}, so izzy-ds could not look for an Xcode project there and took ${options.project}`;
    return files.gaps.some((o) => o.path === g.path)
      ? withHint(`${taken}, and ${uncounted}`, `${gapRemedy(g)}; if the app's project is there, set ${OPT}.project to it; then plan again`)
      : withHint(taken, `if the app's project is there, ${gapRemedy(g)} and set ${OPT}.project to it`);
  });
  const unread = files.gaps.filter((g) => !derived.unsearched.some((o) => o.path === g.path))
    .map((g) => withHint(`${gapProblem(g)}, so ${uncounted}`, `${gapRemedy(g)}, then plan again`));
  const patched = Object.keys(derived.patch).length > 0;
  const next = [...unsearched, ...derived.next, ...unread, ...(patched && developerDir !== undefined ? [catalogNext(developerDir, options)] : [])];
  // an empty patch with something to say goes out too: the planner drops the step and keeps its lines
  if (patched || next.length > 0) steps.push({ kind: 'set-platform-config', platform: 'ios', patch: derived.patch, ...(next.length > 0 ? { next } : {}) });
  // 1. the test kit
  for (const [key, text] of await kitFiles(deps.pkgRoot)) createKit(`${options.testKit}/${key.slice(KIT_PREFIX.length)}`, text, key);
  // 2. the tools package that pins SwiftLint
  const own = ownKitSteps(config);
  steps.push(own.get(`${TOOLS_PACKAGE_DIR}/Package.swift`)!);
  steps.push({ kind: 'run', command: ['swift', 'package', '--package-path', TOOLS_PACKAGE_DIR, 'resolve'], description: 'Resolve the pinned SwiftLint binary' });
  // 3. the kit's SwiftLint config; a first install starts at observe
  steps.push(own.get(KIT_SWIFTLINT)!);
  // 4. the project's SwiftLint config, for the Xcode plugin
  const projectDir = path.posix.dirname(options.project);
  const lintFile = under(projectDir, '.swiftlint.yml');
  const lint = projectSwiftlintStep(lintFile, await disk(lintFile), path.posix.relative(projectDir, KIT_SWIFTLINT));
  if (lint !== null) steps.push(lint);
  // 5. the Xcode project, then 5a. resolving its packages
  const pbxFile = `${options.project}/project.pbxproj`;
  const pbxText = (await readProject(root, options.project, manualStepsUnread(options.testKit, iosDistDir(config), STATES_FILE))).text;
  let brand: string;
  try {
    brand = await resolveIosBrand(root, config, options, ctx.plannedFiles);
  } catch (err) {
    throw new IosInstallError(undefined, `${(err as Error).message} (the app links this brand's tokens package; ${OPT}.brand chooses it)`);
  }
  const statesFile = under(path.posix.dirname(derived.entryFile), STATES_FILE);
  // The gallery registry (review H18): never a second declaration, never a file at its path that is something else.
  // Review L02: whether a file declares it is the Swift checker's answer, from the syntax tree.
  const byHand = `wire it by hand (make sure the target ${options.appTarget} compiles the file that declares ${REGISTRY}, and in the app's entry file, ${BY_HAND}), or fix the file, then plan again`;
  for (const file of derived.registryMentions) {
    if (file === statesFile) continue;
    const text = await readText(root, file, MAX_SWIFT_BYTES, byHand);
    if (text !== null && (await declaresRegistry(root, file, text, deps, byHand))) {
      throw new IosInstallError(file, `declares ${REGISTRY}, which izzy-ds would declare in ${statesFile}, so izzy-ds creates no second one: ` +
        `wire it by hand instead (make sure the target ${options.appTarget} compiles it, and in the app's entry file, ${BY_HAND}), else rename it, then plan again`);
    }
  }
  const statesText = await disk(statesFile);
  if (statesText !== null && !(await declaresRegistry(root, statesFile, statesText, deps, byHand))) {
    throw new IosInstallError(statesFile, `exists but declares no ${REGISTRY}, the gallery registry izzy-ds puts there: rename or move that file, or declare the registry in it by hand, then plan again`);
  }
  const after = integrateXcodeProject(pbxText, {
    project: options.project, appTarget: options.appTarget, appTargetId: derived.appTargetId, projectDir, testKitDir: options.testKit, tokensDir: tokensPackageDir(config, brand), statesFile,
  });
  if (after !== null) {
    steps.push({
      kind: 'integrate', path: pbxFile, before: pbxText, after,
      description: `Link the izzy-ds test kit (IzzyDSGallery), the DSTokens package of brand ${brand} and the pinned SwiftLint build plugin to the target ${options.appTarget}, and add ${statesFile}`,
    });
  }
  // review L04: xcodebuild takes a workspace only with a scheme (Xcode 27.0 exits 64 without one): the app's scheme
  const container = options.workspace === undefined ? ['-project', options.project] : ['-workspace', options.workspace, '-scheme', options.scheme];
  const resolved = options.workspace === undefined ? `${options.project}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved` : `${options.workspace}/xcshareddata/swiftpm/Package.resolved`;
  steps.push({
    kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', ...container],
    description: `Resolve Swift package dependencies; commit Package.resolved (${resolved}) so builds use the pinned versions`,
    // review H19: it reads the DSTokens package the home's build generates, so setup runs it after that build; the list
    // keeps it right after the project edit
    afterBuild: true,
  });
  // 6. the gallery states file: starter content, so no step once it exists
  if (statesText === null) steps.push({ kind: 'create', path: statesFile, contents: galleryStatesSwift(), owner: 'project' });
  // 7. the app entry
  const entry = await entryEdit(root, options, [derived.entryFile], deps);
  if (entry !== null) steps.push(entry);
  // 8. the CI workflow
  createKit(IOS_WORKFLOW_PATH, iosWorkflowYaml(ctx.packageManager, config.packageDir, options, files));
  // 9. the ignore rules: SwiftPM's build folders (.izzy-ds/cache/ is already ignored by the kit's own block)
  const ignore = (await disk('.gitignore')) ?? '';
  const block = `${TOOLS_PACKAGE_DIR}/.build/\n${options.testKit}/.build/\n`;
  if (upsertBlock(ignore, '.gitignore', 'izzy-ds-ios', block) !== ignore) steps.push({ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-ios', block });
  // 10. a full Xcode, on macOS. Setup runs xcodebuild (5a), so without one its apply would stop at that run and roll
  // back: it refuses now, at plan time. Update refuses too, without looking at what is left of its plan (it drops the runs
  // when no file step is left): its pins move for all platforms together, and its runs have to finish on that machine.
  // Last, so a refusal of the project itself (one no Xcode cures) comes first. A caller that sets `only` keeps no run (a
  // run has no path), so a level change doesn't need Xcode. Off macOS the entry step (7) refused already.
  if (ctx.only === undefined && deps.os === 'darwin') {
    try {
      await resolveDeveloperDir(options, deps);
    } catch (err) {
      if (!(err instanceof IosToolError)) throw err;
      throw new IosInstallError(undefined, `izzy-ds sets up and updates an iOS app only on a Mac with a full Xcode, where the plan's runs can finish (xcodebuild resolves the app's Swift packages): ${err.message}`);
    }
  }
  return steps;
}
