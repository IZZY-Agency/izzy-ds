// The iOS install steps (Plan 5 Task 10): what `init` and `adopt` plan for an Xcode project. deriveIosConfig reads the
// project file through the kit's own reader (pbxproj.ts) and spawns nothing; iosInstallSteps returns the steps in the
// plan's order 0-9, and leaves out every step whose result is already on disk, so a second plan holds only the `run`
// steps. Every refusal is an IosInstallError naming the file or the option to set by hand.
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Config, PlatformConfig } from '../../../core/config.js';
import { expandRepoGlobs } from '../../../core/glob.js';
import { loadNativeManifest } from '../../../core/native.js';
import { readBytesCapped, readBytesSafe, sha256 } from '../../../core/safe-fs.js';
import type { InstallContext, PlanStep } from '../../../core/seams.js';
import { upsertBlock } from '../../../lifecycle/plan/blocks.js';
import type { IosDeps } from '../deps.js';
import { iosOptionsSchema, type IosOptions } from '../options.js';
import { isIosSdk } from '../sdk.js';
import { MAX_SWIFT_BYTES } from '../source/inputs.js';
import { swiftlintConfigYaml, swiftlintSeverity } from '../source/swiftlint-config.js';
import { iosDistDir, resolveIosBrand, tokensPackageDir } from '../tokens/meta.js';
import { BY_HAND, entryEdit, refuseLinks } from './entry.js';
import { IosInstallError } from './error.js';
import { dictAt, groupPaths, idList, integrateXcodeProject, readPbx, str, type Pbx } from './pbxproj.js';
import type { PlistDict } from './plist.js';
import { galleryStatesSwift, IOS_WORKFLOW_PATH, iosWorkflowYaml, projectSwiftlintYaml, TOOLS_PACKAGE_DIR, toolsPackageSwift } from './templates.js';

const OPT = 'platforms.ios.options';
const MAX_PBXPROJ_BYTES = 64 * 1024 * 1024; // as the String Catalog gate reads a project file (catalog/gate.ts)
const MAX_TEXT_BYTES = 16 * 1024 * 1024; // a .swiftlint.yml, a .gitignore, a kit file the steps compare
const SKIP = ['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'Carthage', '.git'];
const KIT_PREFIX = 'native-dist/ios/IzzyDSTestKit/';
const KIT_SWIFTLINT = '.izzy-ds/ios/swiftlint.yml';
const STATES_FILE = 'IzzyGalleryStates.swift';
const DESTINATION = 'generic/platform=iOS Simulator';
const APPLICATION = 'com.apple.product-type.application';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

type DerivedKeys = Pick<IosOptions, 'project' | 'scheme' | 'appTarget' | 'bundleId' | 'catalogBuilds' | 'snapshots'>;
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

/** Debug build settings of a target or project (its configuration list's `Debug`). */
function debugSettings(pbx: Pbx, owner: PlistDict | undefined): PlistDict | undefined {
  const list = pbx.byId.get(str(owner, 'buildConfigurationList') ?? '');
  const debug = idList(list, 'buildConfigurations').map((id) => pbx.byId.get(id)).find((c) => str(c, 'name') === 'Debug');
  return dictAt(debug, 'buildSettings');
}

/** The project's iOS application targets: product type application whose effective Debug settings build for iOS (sdk.ts). */
function appTargets(pbx: Pbx): { name: string; target: PlistDict }[] {
  const out: { name: string; target: PlistDict }[] = [];
  const projectSettings = debugSettings(pbx, pbx.project);
  for (const id of idList(pbx.project, 'targets')) {
    const target = pbx.byId.get(id);
    if (str(target, 'isa') !== 'PBXNativeTarget' || str(target, 'productType') !== APPLICATION) continue;
    const own = debugSettings(pbx, target);
    const effective = (key: string) => str(own, key) ?? str(projectSettings, key);
    const name = str(target, 'name');
    if (isIosSdk(effective('SDKROOT'), effective('SUPPORTED_PLATFORMS')) && name !== undefined) out.push({ name, target: target! });
  }
  return out;
}

async function findProjects(root: string): Promise<string[]> {
  const links: string[] = [];
  const files = await expandRepoGlobs(root, ['**/*.xcodeproj', '**/*.xcodeproj/project.pbxproj'], [], { skipNames: SKIP, links });
  if (links.length > 0) throw new IosInstallError(links[0], `is a link; izzy-ds reads only a project inside the repository that is not reached through a link: set ${OPT}.project to the app's project`);
  return files.filter((f) => f.endsWith('.xcodeproj/project.pbxproj')).map((f) => f.slice(0, -'/project.pbxproj'.length));
}

async function readProject(root: string, project: string): Promise<Pbx> {
  const advice = `set ${OPT}.project to the app's project inside the repository`;
  await refuseLinks(root, `${project}/project.pbxproj`, advice);
  const file = `${project}/project.pbxproj`;
  const text = await readText(root, file, MAX_PBXPROJ_BYTES, advice);
  if (text === null) throw new IosInstallError(file, `is missing; ${advice}`);
  return readPbx(text, file);
}

/** The one Swift file of the app target holding `@main`, found through its synchronized groups and its Sources phase. */
async function entryFileOf(root: string, pbx: Pbx, target: PlistDict, appTarget: string, projectDir: string): Promise<string> {
  const paths = groupPaths(pbx, projectDir);
  const synced = idList(target, 'fileSystemSynchronizedGroups').flatMap((g) => paths.get(g) ?? []);
  const swift = new Set(synced.length === 0 ? [] : await expandRepoGlobs(root, synced.map((p) => under(p, '**/*.swift')), [], { skipNames: SKIP }));
  for (const phase of idList(target, 'buildPhases').map((id) => pbx.byId.get(id))) {
    if (str(phase, 'isa') !== 'PBXSourcesBuildPhase') continue;
    for (const bf of idList(phase, 'files')) {
      const p = paths.get(str(pbx.byId.get(bf), 'fileRef') ?? '');
      if (p?.endsWith('.swift')) swift.add(p);
    }
  }
  const mains: string[] = [];
  for (const file of [...swift].sort()) {
    const text = await readText(root, file, MAX_SWIFT_BYTES, `if it is the app's entry file, ${BY_HAND}`);
    if (text?.includes('@main')) mains.push(file);
  }
  if (mains.length === 1) return mains[0]!;
  const what = mains.length === 0 ? 'no Swift file holding @main' : `several Swift files holding @main (${mains.join(', ')})`;
  throw new IosInstallError(undefined, `the target ${appTarget} of ${pbx.file} has ${what}, so izzy-ds can't tell the app's entry file; in it, ${BY_HAND}`);
}

const refuse = (key: string, why: string) => new IosInstallError(undefined, `${why}: set ${OPT}.${key} by hand`);

/**
 * The config of an iOS app, read-only and without spawning anything. `options` holds the derived keys (or, when
 * `current.options` is valid, those keys as the config holds them), never iosOptionsSchema's defaults. `patch` holds
 * the list keys empty in `current` (never `components`) and, only when `current.options` fails the schema, the options
 * merged as `{ ...derived, ...current.options }`. Values the config already sets are used in place of derived ones.
 */
export async function deriveIosConfig(root: string, config: Pick<Config, 'role'>, current: PlatformConfig | undefined, deps: IosDeps): Promise<{
  options: IosOptions; entryFile: string; patch: Patch;
}> {
  void deps; // spawns nothing: the checker is asked only by the entry step
  const given = isObj(current?.options) ? current.options : {};
  const text = (k: string) => (typeof given[k] === 'string' ? (given[k] as string) : undefined);
  const valid = iosOptionsSchema.safeParse(current?.options).success;

  let project = text('project');
  if (project === undefined) {
    const found: { project: string; pbx: Pbx }[] = [];
    for (const p of await findProjects(root)) {
      const pbx = await readProject(root, p);
      if (appTargets(pbx).length > 0) found.push({ project: p, pbx });
    }
    if (found.length !== 1) {
      throw refuse('project', found.length === 0 ? 'no Xcode project outside .izzy-ds, Pods, node_modules and .build has an iOS application target' : `several Xcode projects have an iOS application target (${found.map((f) => f.project).join(', ')})`);
    }
    project = found[0]!.project;
  }
  const pbx = await readProject(root, project);
  const apps = appTargets(pbx);
  const appTarget = text('appTarget') ?? (apps.length === 1 ? apps[0]!.name : undefined);
  if (appTarget === undefined) {
    throw refuse('appTarget', apps.length === 0 ? `${project} has no iOS application target` : `${project} has several iOS application targets (${apps.map((a) => a.name).join(', ')})`);
  }
  const target = idList(pbx.project, 'targets').map((id) => pbx.byId.get(id)).find((t) => str(t, 'isa') === 'PBXNativeTarget' && str(t, 'name') === appTarget);
  if (target === undefined) throw refuse('appTarget', `${project} has no target named ${JSON.stringify(appTarget)}`);

  const scheme = text('scheme') ?? appTarget;
  if (text('scheme') === undefined && (scheme.startsWith('-') || CONTROL.test(scheme))) {
    throw refuse('scheme', `the target's name ${JSON.stringify(scheme)} can't be a scheme izzy-ds passes to xcodebuild (it starts with "-" or holds a control character)`);
  }
  let bundleId = text('bundleId');
  if (bundleId === undefined) {
    const id = str(debugSettings(pbx, target), 'PRODUCT_BUNDLE_IDENTIFIER');
    if (id === undefined || id.includes('$(')) throw refuse('bundleId', id === undefined ? `the target ${appTarget} has no Debug PRODUCT_BUNDLE_IDENTIFIER` : `the target ${appTarget}'s Debug PRODUCT_BUNDLE_IDENTIFIER ${JSON.stringify(id)} is built from a build setting`);
    bundleId = id;
  }
  const projectDir = path.posix.dirname(project);
  const snapshots = text('snapshots') ?? under(projectDir, 'IzzyDSSnapshots');
  const catalogBuilds = Array.isArray(given.catalogBuilds) ? (given.catalogBuilds as IosOptions['catalogBuilds']) : [{ scheme, destination: DESTINATION }];
  const derived: DerivedKeys = { project, scheme, appTarget, bundleId, catalogBuilds, snapshots };

  const entryFile = await entryFileOf(root, pbx, target, appTarget, projectDir);
  const entryDir = path.posix.dirname(entryFile);
  const lists: Record<ListKey, string[]> = {
    source: [under(projectDir, '**/*.swift')],
    generated: [`${iosDistDir(config)}/**`],
    galleries: [under(entryDir, STATES_FILE), under(entryDir, 'Gallery/<component>Gallery.swift'), `${snapshots}/**`],
    translations: [under(projectDir, '**/*.xcstrings')],
  };
  const patch: Patch = {};
  for (const k of ['source', 'generated', 'galleries', 'translations'] as const) if ((current?.[k] ?? []).length === 0) patch[k] = lists[k];
  if (!valid) {
    const merged = { ...derived, ...given };
    const check = iosOptionsSchema.safeParse(merged);
    if (!check.success) {
      const issue = check.error.issues[0]!;
      throw new IosInstallError(undefined, `${OPT}.${issue.path.join('.')}: ${issue.message}; set it by hand`);
    }
    patch.options = merged;
  }
  return { options: (valid ? given : derived) as IosOptions, entryFile, patch };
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

/** The step for the project's `.swiftlint.yml` (Plan 5 Task 10 step 4), or null when it already inherits the kit's. */
function projectSwiftlintStep(file: string, disk: string | null, parent: string): PlanStep | null {
  const desired = projectSwiftlintYaml(parent);
  if (disk === null) return { kind: 'create', path: file, contents: desired, owner: 'project' };
  const line = `parent_config: ${parent}`;
  if (disk.split(/\r?\n/).includes(line)) return null;
  let doc: unknown;
  try {
    doc = parseYaml(disk);
  } catch {
    doc = undefined;
  }
  const plain = (doc === null || isObj(doc)) && !(isObj(doc) && ('parent_config' in doc || 'only_rules' in doc));
  if (plain) {
    const eol = disk.includes('\r\n') ? '\r\n' : '\n';
    return { kind: 'integrate', path: file, before: disk, after: `${line}${eol}${disk}`, description: `Inherit izzy-ds's SwiftLint rules in the Xcode build: add \`${line}\`` };
  }
  return { kind: 'create', path: file, contents: desired, owner: 'project' }; // a collision Plan 3 reports; never overwritten
}

/** The steps that install izzy-ds into an iOS app, in Plan 5 Task 10's order. */
export async function iosInstallSteps(ctx: InstallContext, deps: IosDeps): Promise<PlanStep[]> {
  const { root, config } = ctx;
  const current = config.platforms.ios;
  const derived = await deriveIosConfig(root, config, current, deps);
  const options = iosOptionsSchema.parse(derived.patch.options ?? current?.options);
  const steps: PlanStep[] = [];
  const disk = (rel: string, advice = 'fix or remove it, then plan again') => readText(root, rel, MAX_TEXT_BYTES, advice);
  const createUnlessSame = async (rel: string, contents: string, owner: 'kit' | 'project', source?: string) => {
    if ((await disk(rel)) !== contents) steps.push({ kind: 'create', path: rel, contents, owner, ...(source === undefined ? {} : { source }) });
  };

  // 0. the config
  if (Object.keys(derived.patch).length > 0) steps.push({ kind: 'set-platform-config', platform: 'ios', patch: derived.patch });
  // 1. the test kit
  for (const [key, text] of await kitFiles(deps.pkgRoot)) await createUnlessSame(`${options.testKit}/${key.slice(KIT_PREFIX.length)}`, text, 'kit', key);
  // 2. the tools package that pins SwiftLint
  await createUnlessSame(`${TOOLS_PACKAGE_DIR}/Package.swift`, toolsPackageSwift(), 'kit');
  steps.push({ kind: 'run', command: ['swift', 'package', '--package-path', TOOLS_PACKAGE_DIR, 'resolve'], description: 'Resolve the pinned SwiftLint binary' });
  // 3. the kit's SwiftLint config; a first install starts at observe
  await createUnlessSame(KIT_SWIFTLINT, swiftlintConfigYaml(swiftlintSeverity(current?.level ?? 'observe')), 'kit');
  // 4. the project's SwiftLint config, for the Xcode plugin
  const projectDir = path.posix.dirname(options.project);
  const lintFile = under(projectDir, '.swiftlint.yml');
  const lint = projectSwiftlintStep(lintFile, await disk(lintFile), path.posix.relative(projectDir, KIT_SWIFTLINT));
  if (lint !== null) steps.push(lint);
  // 5. the Xcode project, then 5a. resolving its packages
  const pbxFile = `${options.project}/project.pbxproj`;
  const pbxText = (await readProject(root, options.project)).text;
  let brand: string;
  try {
    brand = await resolveIosBrand(root, config, options, ctx.plannedFiles);
  } catch (err) {
    throw new IosInstallError(undefined, `${(err as Error).message} (the app links this brand's tokens package; ${OPT}.brand chooses it)`);
  }
  const statesFile = under(path.posix.dirname(derived.entryFile), STATES_FILE);
  const after = integrateXcodeProject(pbxText, {
    project: options.project, appTarget: options.appTarget, projectDir, testKitDir: options.testKit, tokensDir: tokensPackageDir(config, brand), statesFile,
  });
  if (after !== null) {
    steps.push({
      kind: 'integrate', path: pbxFile, before: pbxText, after,
      description: `Link the izzy-ds test kit (IzzyDSGallery), the DSTokens package of brand ${brand} and the pinned SwiftLint build plugin to the target ${options.appTarget}, and add ${statesFile}`,
    });
  }
  const container = options.workspace === undefined ? ['-project', options.project] : ['-workspace', options.workspace];
  const resolved = options.workspace === undefined ? `${options.project}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved` : `${options.workspace}/xcshareddata/swiftpm/Package.resolved`;
  steps.push({
    kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', ...container],
    description: `Resolve Swift package dependencies; commit Package.resolved (${resolved}) so builds use the pinned versions`,
  });
  // 6. the gallery states file: starter content, so no step once it exists
  if ((await disk(statesFile)) === null) steps.push({ kind: 'create', path: statesFile, contents: galleryStatesSwift(), owner: 'project' });
  // 7. the app entry
  const entry = await entryEdit(root, options, [derived.entryFile], deps);
  if (entry !== null) steps.push(entry);
  // 8. the CI workflow
  await createUnlessSame(IOS_WORKFLOW_PATH, iosWorkflowYaml(ctx.packageManager, config.packageDir, options.timeouts), 'kit');
  // 9. the ignore rules: SwiftPM's build folders (.izzy-ds/cache/ is already ignored by the kit's own block)
  const ignore = (await disk('.gitignore')) ?? '';
  const block = `${TOOLS_PACKAGE_DIR}/.build/\n${options.testKit}/.build/\n`;
  if (upsertBlock(ignore, '.gitignore', 'izzy-ds-ios', block) !== ignore) steps.push({ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-ios', block });
  return steps;
}
