// The Xcode project edit of the install steps (Plan 5 Task 10 step 5; coordinator ruling of 2026-12-15). The team's
// project.pbxproj is read with the kit's own reader (plist.ts) and edited by inserting text only: new objects go into
// their section (at their id's place when the section is sorted, else at its end; a missing section is created in its
// alphabetical place), new ids are appended to existing arrays, a missing array key is added in its alphabetical place.
// No other line changes, except an inline `( … )` array that has to become multi-line. The result is then read again
// and must be the old graph plus exactly the planned objects and references, with the old lines still there in order;
// anything else is an IosInstallError that says what to add by hand, never a partial edit. New ids are the first 24 hex
// digits of a sha256 of what the object is, so planning twice gives the same bytes. Values are written in Xcode's form.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isIosSdk } from '../sdk.js';
import { SWIFTLINT_VERSION } from '../source/swiftlint.js';
import { IosInstallError } from './error.js';
import { lineAt, readPlist, type PlistArray, type PlistDict, type PlistNode } from './plist.js';

export const SWIFTLINT_PLUGINS_URL = 'https://github.com/SimplyDanny/SwiftLintPlugins';
export const SWIFTLINT_PLUGIN_PRODUCT = 'plugin:SwiftLintBuildToolPlugin';
export const GALLERY_PRODUCT = 'IzzyDSGallery';
export const TOKENS_PRODUCT = 'DSTokens';

/**
 * Repo-relative paths, except `appTarget` (a target name) and `appTargetId` (its object id, when the caller resolved it
 * already: it must be the target resolveAppTarget gives). `project` is the `.xcodeproj` the edit is for.
 */
export interface PbxIntegration { project: string; appTarget: string; appTargetId?: string; projectDir: string; testKitDir: string; tokensDir: string; statesFile: string }

export interface Pbx { text: string; file: string; root: PlistDict; objects: PlistDict; byId: ReadonlyMap<string, PlistDict>; project: PlistDict; projectId: string }

export const str = (d: PlistDict | undefined, key: string): string | undefined => {
  const v = d?.byKey.get(key)?.value;
  return v?.kind === 'string' ? v.value : undefined;
};
export const idList = (d: PlistDict | undefined, key: string): string[] => {
  const v = d?.byKey.get(key)?.value;
  return v?.kind === 'array' ? v.items.flatMap((i) => (i.kind === 'string' ? [i.value] : [])) : [];
};
export const dictAt = (d: PlistDict | undefined, key: string): PlistDict | undefined => {
  const v = d?.byKey.get(key)?.value;
  return v?.kind === 'dict' ? v : undefined;
};

/** Reads a project file: its objects by id and its PBXProject. */
export function readPbx(text: string, file: string): Pbx {
  const root = readPlist(text, file);
  const objects = root.byKey.get('objects')?.value;
  const rootObject = str(root, 'rootObject');
  if (objects?.kind !== 'dict' || rootObject === undefined) throw new IosInstallError(file, 'it has no objects or no root object');
  const byId = new Map<string, PlistDict>();
  for (const e of objects.entries) if (e.value.kind === 'dict') byId.set(e.key.value, e.value);
  const project = byId.get(rootObject);
  if (str(project, 'isa') !== 'PBXProject') throw new IosInstallError(file, `its root object ${rootObject} is not a PBXProject`);
  return { text, file, root, objects, byId, project: project!, projectId: rootObject };
}

const APPLICATION = 'com.apple.product-type.application';
const APP_TARGET_OPTION = 'platforms.ios.options.appTarget';

/** Debug build settings of a target or project (its configuration list's `Debug`). */
export function debugSettings(pbx: Pbx, owner: PlistDict | undefined): PlistDict | undefined {
  const list = pbx.byId.get(str(owner, 'buildConfigurationList') ?? '');
  const debug = idList(list, 'buildConfigurations').map((id) => pbx.byId.get(id)).find((c) => str(c, 'name') === 'Debug');
  return dictAt(debug, 'buildSettings');
}

export interface AppTarget { id: string; name: string; target: PlistDict }

/** The project's iOS application targets: product type application whose effective Debug settings build for iOS (sdk.ts). */
export function iosAppTargets(pbx: Pbx): AppTarget[] {
  const out: AppTarget[] = [];
  const projectSettings = debugSettings(pbx, pbx.project);
  for (const id of idList(pbx.project, 'targets')) {
    const target = pbx.byId.get(id);
    if (str(target, 'isa') !== 'PBXNativeTarget' || str(target, 'productType') !== APPLICATION) continue;
    const own = debugSettings(pbx, target);
    const effective = (key: string) => str(own, key) ?? str(projectSettings, key);
    const name = str(target, 'name');
    if (isIosSdk(effective('SDKROOT'), effective('SUPPORTED_PLATFORMS')) && name !== undefined) out.push({ id, name, target: target! });
  }
  return out;
}

/**
 * The one iOS application target, by its object id (review H03): the only one when `name` is not given, else the only
 * one of that name (a framework or a macOS app of the same name is never it). Anything else is an IosInstallError
 * naming platforms.ios.options.appTarget; `id`, when given, must be the target this rule picks.
 */
export function resolveAppTarget(pbx: Pbx, name: string | undefined, id?: string): AppTarget {
  const apps = iosAppTargets(pbx);
  const named = name === undefined ? apps : apps.filter((a) => a.name === name);
  const where = name === undefined ? '' : ` named ${JSON.stringify(name)}`;
  // issue #143: the example is a real application target; with none in the project, no appTarget settles it (review
  // codex-1 #8), so the refusal names no option
  const real = named[0]?.name ?? apps[0]?.name;
  const option = real === undefined ? undefined : { key: 'appTarget', example: real };
  if (named.length === 0) throw new IosInstallError(pbx.file, `it has no iOS application target${where}: set ${APP_TARGET_OPTION} to the app's target`, option);
  if (named.length > 1) throw new IosInstallError(pbx.file, `it has several iOS application targets${where} (${named.map((a) => `${a.name} ${a.id}`).join(', ')}): set ${APP_TARGET_OPTION} to the app's target, or rename one`, option);
  if (id !== undefined && named[0]!.id !== id) throw new IosInstallError(pbx.file, `the target ${id} is not the iOS application target${where}: set ${APP_TARGET_OPTION} to the app's target`, option);
  return named[0]!;
}

/**
 * The repo-relative path of every group, synchronized group and file reference reachable from the main group whose
 * path Xcode resolves from the project folder (`<group>` and `SOURCE_ROOT`); others (built products, the SDK) are left out.
 */
export function groupPaths(pbx: Pbx, projectDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (id: string, parent: string, depth: number) => {
    const o = pbx.byId.get(id);
    if (o === undefined || out.has(id) || depth > 64) return;
    const tree = str(o, 'sourceTree');
    const own = str(o, 'path') ?? '';
    const base = tree === '<group>' ? parent : tree === 'SOURCE_ROOT' ? projectDir : undefined;
    if (base === undefined) return;
    const p = path.posix.normalize(path.posix.join(base, own));
    out.set(id, p);
    for (const child of idList(o, 'children')) walk(child, p, depth + 1);
  };
  const main = str(pbx.project, 'mainGroup');
  if (main !== undefined) walk(main, projectDir, 0);
  return out;
}

// Synchronized folders (review H07): a file under a target's synchronized folder belongs to the target unless the
// folder's exceptions say otherwise. The kinds and keys are the ones Xcode 27's DevToolsCore names (evidence
// H07-xcode-exception-kinds.txt): a PBXFileSystemSynchronizedBuildFileExceptionSet for a target lists in
// `membershipExceptions` the paths (files or folders, relative to the folder) that target leaves out; per-path keys
// (`attributesByRelativePath`, `platformFiltersByRelativePath`, …), a build-phase exception set of one of the target's
// phases, a file-type override (`explicitFileTypes`), an `explicitFolders` entry, or any key or kind not known here make
// membership uncertain, and the caller refuses rather than guess.
const BUILD_FILE_EXCEPTION_KEYS = new Set(['isa', 'target', 'membershipExceptions', 'attributesByRelativePath', 'additionalCompilerFlagsByRelativePath', 'platformFiltersByRelativePath', 'assetTagsByRelativePath', 'publicHeaders', 'privateHeaders']);
const PHASE_EXCEPTION_KEYS = new Set(['isa', 'buildPhase', 'membershipExceptions', 'attributesByRelativePath', 'additionalCompilerFlagsByRelativePath', 'platformFiltersByRelativePath']);
const ROOT_GROUP_KEYS = new Set(['isa', 'exceptions', 'explicitFileTypes', 'explicitFolders', 'path', 'name', 'sourceTree']);

export type Membership = { kind: 'outside' } | { kind: 'member' } | { kind: 'excluded' | 'uncertain'; why: string };

/** Whether `file` (repo-relative) is compiled into the target through one of its synchronized folders. */
export function syncedMembership(pbx: Pbx, targetId: string, paths: ReadonlyMap<string, string>, file: string): Membership {
  const target = pbx.byId.get(targetId);
  const holders = idList(target, 'fileSystemSynchronizedGroups').flatMap((g) => {
    const p = paths.get(g);
    return p !== undefined && (p === '.' || file.startsWith(`${p}/`)) ? [{ g, rel: p === '.' ? file : file.slice(p.length + 1) }] : [];
  });
  if (holders.length === 0) return { kind: 'outside' };
  if (holders.length > 1) return { kind: 'uncertain', why: `it is under several synchronized folders of the target (${holders.map((h) => h.g).join(', ')})` };
  const { g, rel } = holders[0]!;
  const group = pbx.byId.get(g)!;
  const covers = (p: string) => rel === p || rel.startsWith(`${p.replace(/\/+$/, '')}/`);
  const listed = (d: PlistDict, key: string): boolean => {
    const v = d.byKey.get(key)?.value;
    if (v === undefined) return false;
    if (v.kind === 'array') return v.items.some((it) => it.kind === 'string' && covers(it.value));
    if (v.kind === 'dict') return v.entries.some((e) => covers(e.key.value));
    return true; // a shape not known here
  };
  const unknownKey = (d: PlistDict, known: ReadonlySet<string>) => d.entries.find((e) => !known.has(e.key.value))?.key.value;
  const odd = unknownKey(group, ROOT_GROUP_KEYS);
  if (odd !== undefined) return { kind: 'uncertain', why: `its synchronized folder ${g} has the key ${odd}, which izzy-ds does not know` };
  if (listed(group, 'explicitFileTypes') || listed(group, 'explicitFolders')) return { kind: 'uncertain', why: `its synchronized folder ${g} overrides its file type or treats a folder of it as one item` };
  let excludedBy: string | undefined;
  const phasesOfTarget = new Set(idList(target, 'buildPhases'));
  for (const id of idList(group, 'exceptions')) {
    const set = pbx.byId.get(id);
    const kind = str(set, 'isa');
    if (set === undefined) return { kind: 'uncertain', why: `the exception set ${id} of its synchronized folder is missing` };
    if (kind === 'PBXFileSystemSynchronizedBuildFileExceptionSet') {
      if (str(set, 'target') !== targetId) continue;
      const k = unknownKey(set, BUILD_FILE_EXCEPTION_KEYS);
      if (k !== undefined) return { kind: 'uncertain', why: `the exception set ${id} has the key ${k}, which izzy-ds does not know` };
      for (const key of BUILD_FILE_EXCEPTION_KEYS) {
        if (key === 'isa' || key === 'target' || key === 'membershipExceptions' || !listed(set, key)) continue;
        return { kind: 'uncertain', why: `the exception set ${id} gives it ${key}` };
      }
      if (listed(set, 'membershipExceptions')) excludedBy = id;
    } else if (kind === 'PBXFileSystemSynchronizedGroupBuildPhaseMembershipExceptionSet') {
      if (!phasesOfTarget.has(str(set, 'buildPhase') ?? '')) continue;
      const k = unknownKey(set, PHASE_EXCEPTION_KEYS);
      if (k !== undefined || [...PHASE_EXCEPTION_KEYS].some((key) => key !== 'isa' && key !== 'buildPhase' && listed(set, key))) {
        return { kind: 'uncertain', why: `the build-phase exception set ${id} names it or a folder of it` };
      }
    } else {
      return { kind: 'uncertain', why: `its synchronized folder has an exception set ${id} of a kind izzy-ds does not know (${kind ?? 'none'})` };
    }
  }
  return excludedBy === undefined ? { kind: 'member' } : { kind: 'excluded', why: `the exception set ${excludedBy} of its synchronized folder excludes it from the target` };
}

type Value = { ref: string; comment: string } | { text: string } | { dict: [string, Value][] };
interface NewObject { id: string; isa: string; comment: string; oneLine: boolean; fields: [string, Value][] }
interface Add { owner: string; key: string; id: string; comment: string }

const BARE_OUT = /^[A-Za-z0-9_./]+$/;
const quote = (v: string) => (BARE_OUT.test(v) ? v : `"${v.replace(/[\\"]/g, '\\$&')}"`);
const comment = (c: string) => `/* ${c.replace(/\*\//g, '* /')} */`;
const normal = (p: string | undefined) => (p === undefined ? undefined : path.posix.normalize(p).replace(/\/+$/, ''));
const sameUrl = (a: string | undefined, b: string) => a !== undefined && a.toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '') === b.toLowerCase();

const addByHand = (target: string, testKit: string, tokens: string, statesFile: string): string =>
  `add them by hand in Xcode, to ${target}: the local packages ${testKit} (product ${GALLERY_PRODUCT}) and ` +
  `${tokens} (product ${TOKENS_PRODUCT}), the package ${SWIFTLINT_PLUGINS_URL} at exactly ${SWIFTLINT_VERSION} with its ` +
  `SwiftLintBuildToolPlugin under Run Build Tool Plug-ins, and the file ${statesFile}`;

function manualSteps(i: PbxIntegration): string {
  const rel = (p: string) => path.posix.relative(i.projectDir, p) || '.';
  return addByHand(`the target ${i.appTarget}`, rel(i.testKitDir), rel(i.tokensDir), i.statesFile);
}

/**
 * The by-hand lines when the project file can't be read (review L01): what the install would add, named as far as it is
 * known before the file is read (repo-relative; the brand and the entry file's folder come from the project).
 */
export function manualStepsUnread(testKitDir: string, iosDistDir: string, statesFile: string): string {
  return addByHand("the app's target", testKitDir, `${iosDistDir}/<brand>/DSTokens`, `${statesFile} beside the app's entry file`);
}

/** What the edit adds: new objects and the ids appended to existing arrays. Throws when the project can't take it. */
function planEdit(pbx: Pbx, i: PbxIntegration): { objects: NewObject[]; adds: Add[] } {
  const fail = (message: string) => new IosInstallError(pbx.file, message);
  const taken = new Set(pbx.byId.keys());
  const newId = (what: string): string => {
    for (let n = 0; ; n++) {
      const id = createHash('sha256').update(`izzy-ds\0${i.project}\0${what}${n === 0 ? '' : `\0${n}`}`).digest('hex').slice(0, 24).toUpperCase();
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
  };
  const objects: NewObject[] = [];
  const adds: Add[] = [];
  const comments = new Map<string, string>();
  const commentOf = (id: string): string => comments.get(id) ?? existingComment(pbx, id);
  const create = (what: string, isa: string, note: string, fields: [string, Value][], oneLine = false): string => {
    const id = newId(what);
    objects.push({ id, isa, comment: note, oneLine, fields });
    comments.set(id, note);
    return id;
  };
  const isa = (id: string) => str(pbx.byId.get(id), 'isa');

  const { id: targetId, target } = resolveAppTarget(pbx, i.appTarget, i.appTargetId);
  // The target's phases of a kind (review H06): a link in any of them counts; one is added only when there is exactly one.
  const phases = (kind: string): string[] => idList(target, 'buildPhases').filter((p) => isa(p) === kind);
  const phase = (kind: string): string => {
    const all = phases(kind);
    if (all.length === 0) throw fail(`the target ${i.appTarget} has no ${kind}; ${manualSteps(i)}`);
    if (all.length > 1) throw fail(`the target ${i.appTarget} has several ${kind}s (${all.join(', ')}), so izzy-ds can't tell which one to add to; ${manualSteps(i)}`);
    return all[0]!;
  };
  const inPhases = (kind: string, field: string, ref: string) => phases(kind).some((ph) => idList(pbx.byId.get(ph), 'files').some((f) => str(pbx.byId.get(f), field) === ref));

  const refs = idList(pbx.project, 'packageReferences');
  const localRef = (dir: string): string => {
    const rel = path.posix.relative(i.projectDir, dir) || '.';
    const found = refs.find((r) => isa(r) === 'XCLocalSwiftPackageReference' && normal(str(pbx.byId.get(r), 'relativePath')) === rel);
    if (found !== undefined) return found;
    const id = create(`XCLocalSwiftPackageReference ${rel}`, 'XCLocalSwiftPackageReference', `XCLocalSwiftPackageReference "${rel}"`, [['relativePath', { text: rel }]]);
    adds.push({ owner: pbx.projectId, key: 'packageReferences', id, comment: commentOf(id) });
    return id;
  };
  const remoteRef = (): string => {
    const found = refs.find((r) => isa(r) === 'XCRemoteSwiftPackageReference' && sameUrl(str(pbx.byId.get(r), 'repositoryURL'), SWIFTLINT_PLUGINS_URL));
    if (found !== undefined) return found;
    const id = create(`XCRemoteSwiftPackageReference ${SWIFTLINT_PLUGINS_URL}`, 'XCRemoteSwiftPackageReference', 'XCRemoteSwiftPackageReference "SwiftLintPlugins"', [
      ['repositoryURL', { text: SWIFTLINT_PLUGINS_URL }],
      ['requirement', { dict: [['kind', { text: 'exactVersion' }], ['version', { text: SWIFTLINT_VERSION }]] }],
    ]);
    adds.push({ owner: pbx.projectId, key: 'packageReferences', id, comment: commentOf(id) });
    return id;
  };
  const productDep = (pkg: string, name: string): string =>
    create(`XCSwiftPackageProductDependency ${name}`, 'XCSwiftPackageProductDependency', name, [
      ['package', { ref: pkg, comment: commentOf(pkg) }],
      ['productName', { text: name }],
    ]);

  // Products linked into the app (review H04): a product dependency on the target and a build file in a Frameworks
  // phase, each matched by product name and by package. A link from another package is refused; what is missing of a
  // link that is uniquely identifiable is completed, never duplicated.
  const lineOf = (id: string): number => {
    const e = pbx.objects.byKey.get(id);
    return e === undefined ? 0 : lineAt(pbx.text, e.key.start);
  };
  const packageName = (ref: string | undefined): string => {
    const r = pbx.byId.get(ref ?? '');
    return str(r, 'relativePath') ?? str(r, 'repositoryURL') ?? (ref === undefined ? 'no package' : `the object ${ref}`);
  };
  const isProduct = (d: string, name: string) => isa(d) === 'XCSwiftPackageProductDependency' && str(pbx.byId.get(d), 'productName') === name;
  const frameworkProducts = (name: string) =>
    phases('PBXFrameworksBuildPhase').flatMap((ph) => idList(pbx.byId.get(ph), 'files').flatMap((f) => str(pbx.byId.get(f), 'productRef') ?? [])).filter((d) => isProduct(d, name));
  for (const [dir, name, option] of [[i.testKitDir, GALLERY_PRODUCT, 'testKit'], [i.tokensDir, TOKENS_PRODUCT, 'brand']] as const) {
    const rel = path.posix.relative(i.projectDir, dir) || '.';
    const wanted = refs.filter((r) => isa(r) === 'XCLocalSwiftPackageReference' && normal(str(pbx.byId.get(r), 'relativePath')) === rel);
    if (wanted.length > 1) throw fail(`it references the local package ${rel} more than once (${wanted.join(', ')}); ${manualSteps(i)}`);
    const onTarget = idList(target, 'packageProductDependencies').filter((d) => isProduct(d, name));
    const linked = [...new Set([...onTarget, ...frameworkProducts(name)])];
    for (const d of linked) {
      const pkg = str(pbx.byId.get(d), 'package');
      if (pkg === undefined || !wanted.includes(pkg)) {
        throw fail(
          `the target ${i.appTarget} links ${name} (line ${lineOf(d)}) from ${packageName(pkg)}, not from ${rel}: set platforms.ios.options.${option} to match the package the app links, ` +
            `or remove that link in Xcode and plan again; ${manualSteps(i)}`,
        );
      }
    }
    if (linked.length > 1) throw fail(`the target ${i.appTarget} links ${name} more than once (${linked.map((d) => `line ${lineOf(d)}`).join(', ')}); ${manualSteps(i)}`);
    const dep = linked[0] ?? productDep(localRef(dir), name);
    if (!onTarget.includes(dep)) adds.push({ owner: targetId, key: 'packageProductDependencies', id: dep, comment: name });
    if (!inPhases('PBXFrameworksBuildPhase', 'productRef', dep)) {
      const frameworks = phase('PBXFrameworksBuildPhase');
      const bf = create(`PBXBuildFile ${name} in Frameworks`, 'PBXBuildFile', `${name} in Frameworks`, [['productRef', { ref: dep, comment: name }]], true);
      adds.push({ owner: frameworks, key: 'files', id: bf, comment: `${name} in Frameworks` });
    }
  }

  // The SwiftLint build-tool plugin (review H05): a target dependency on the plugin product of the SwiftLintPlugins
  // package reference, whose requirement is exactly the pinned version (the kit's rules are checked against it only).
  const remotes = refs.filter((r) => isa(r) === 'XCRemoteSwiftPackageReference' && sameUrl(str(pbx.byId.get(r), 'repositoryURL'), SWIFTLINT_PLUGINS_URL));
  if (remotes.length > 1) throw fail(`it references ${SWIFTLINT_PLUGINS_URL} more than once (${remotes.map((r) => `line ${lineOf(r)}`).join(', ')}); ${manualSteps(i)}`);
  const requirePin = (ref: string): void => {
    const r = pbx.byId.get(ref)!;
    const req = r.byKey.get('requirement');
    const d = dictAt(r, 'requirement');
    const exact = d !== undefined && d.entries.length === 2 && str(d, 'kind') === 'exactVersion' && str(d, 'version') === SWIFTLINT_VERSION;
    if (!exact) {
      const line = req === undefined ? lineOf(ref) : lineAt(pbx.text, req.key.start);
      throw fail(
        `the package ${SWIFTLINT_PLUGINS_URL} (line ${line}) is not required at exactly ${SWIFTLINT_VERSION}: change its requirement (line ${line}) to Exact Version ${SWIFTLINT_VERSION} ` +
          `in Xcode (izzy-ds's SwiftLint rules are checked against that version only); ${manualSteps(i)}`,
      );
    }
  };
  const pluginDeps = idList(target, 'dependencies').flatMap((td) => str(pbx.byId.get(td), 'productRef') ?? []).filter((d) => isProduct(d, SWIFTLINT_PLUGIN_PRODUCT));
  for (const d of pluginDeps) {
    const pkg = str(pbx.byId.get(d), 'package');
    if (pkg === undefined || !remotes.includes(pkg)) {
      throw fail(`the target ${i.appTarget}'s ${SWIFTLINT_PLUGIN_PRODUCT} (line ${lineOf(d)}) is from ${packageName(pkg)}, not from the SwiftLintPlugins package ${SWIFTLINT_PLUGINS_URL}; ${manualSteps(i)}`);
    }
    requirePin(pkg);
  }
  if (pluginDeps.length === 0) {
    if (remotes.length === 1) requirePin(remotes[0]!);
    const dep = productDep(remoteRef(), SWIFTLINT_PLUGIN_PRODUCT);
    const td = create(`PBXTargetDependency ${SWIFTLINT_PLUGIN_PRODUCT}`, 'PBXTargetDependency', 'PBXTargetDependency', [['productRef', { ref: dep, comment: SWIFTLINT_PLUGIN_PRODUCT }]]);
    adds.push({ owner: targetId, key: 'dependencies', id: td, comment: 'PBXTargetDependency' });
  }

  // The gallery states file: nothing when a synchronized group of the target holds its folder; else a file reference
  // in the group of that folder and a build file in the Sources phase.
  const paths = groupPaths(pbx, i.projectDir);
  const statesDir = path.posix.dirname(i.statesFile);
  const membership = syncedMembership(pbx, targetId, paths, i.statesFile);
  if (membership.kind === 'excluded' || membership.kind === 'uncertain') {
    const what = membership.kind === 'excluded' ? 'is excluded' : 'has an uncertain membership';
    throw fail(`${i.statesFile} ${what} in the target ${i.appTarget} (${membership.why}), so izzy-ds can't tell it will be compiled; ${manualSteps(i)}, and make sure the target compiles it`);
  }
  const synced = membership.kind === 'member';
  if (!synced) {
    const name = path.posix.basename(i.statesFile);
    const group = [...paths].find(([id, p]) => p === statesDir && isa(id) === 'PBXGroup')?.[0];
    if (group === undefined) throw fail(`no group of the project is the folder ${statesDir}; ${manualSteps(i)}`);
    let ref = idList(pbx.byId.get(group), 'children').find((c) => paths.get(c) === i.statesFile);
    if (ref === undefined) {
      ref = create(`PBXFileReference ${i.statesFile}`, 'PBXFileReference', name, [
        ['lastKnownFileType', { text: 'sourcecode.swift' }],
        ['path', { text: name }],
        ['sourceTree', { text: '<group>' }],
      ], true);
      adds.push({ owner: group, key: 'children', id: ref, comment: name });
    }
    if (!inPhases('PBXSourcesBuildPhase', 'fileRef', ref)) {
      const sources = phase('PBXSourcesBuildPhase');
      const bf = create(`PBXBuildFile ${i.statesFile} in Sources`, 'PBXBuildFile', `${name} in Sources`, [['fileRef', { ref: ref!, comment: name }]], true);
      adds.push({ owner: sources, key: 'files', id: bf, comment: `${name} in Sources` });
    }
  }
  return { objects, adds };
}

/** The comment Xcode wrote after an object's id, e.g. `XCLocalSwiftPackageReference ".."`. */
function existingComment(pbx: Pbx, id: string): string {
  const e = pbx.objects.byKey.get(id);
  const m = e === undefined ? null : /^\s*\/\*\s*(.*?)\s*\*\//.exec(pbx.text.slice(e.key.end, e.value.start));
  return m?.[1] ?? str(pbx.byId.get(id), 'isa') ?? id;
}

/** Two nodes hold the same graph (offsets and dictionary order aside). */
function sameNode(a: PlistNode, b: PlistNode): boolean {
  if (a.kind === 'string') return b.kind === 'string' && a.value === b.value;
  if (a.kind === 'data') return b.kind === 'data' && a.hex === b.hex;
  if (a.kind === 'array') return b.kind === 'array' && a.items.length === b.items.length && a.items.every((x, k) => sameNode(x, b.items[k]!));
  return b.kind === 'dict' && a.entries.length === b.entries.length && a.entries.every((e) => {
    const o = b.byKey.get(e.key.value);
    return o !== undefined && sameNode(e.value, o.value);
  });
}

/**
 * The edited file's graph is the old one plus exactly the planned objects and array items, checked in one pass over
 * the two trees (review H08: no plain copies of either graph are made).
 */
function matchesPlan(before: Pbx, after: Pbx, edit: { objects: NewObject[]; adds: Add[] }): boolean {
  const rootKeys = before.root.entries.filter((e) => e.key.value !== 'objects');
  if (after.root.entries.length !== before.root.entries.length || !rootKeys.every((e) => {
    const o = after.root.byKey.get(e.key.value);
    return o !== undefined && sameNode(e.value, o.value);
  })) return false;
  if (after.objects.entries.length !== before.objects.entries.length + edit.objects.length) return false;
  for (const o of edit.objects) {
    const got = after.objects.byKey.get(o.id)?.value;
    const want = Object.fromEntries([['isa', o.isa], ...o.fields.map(([k, v]) => [k, plainValue(v)])]);
    if (got === undefined || !isDeepStrictEqual(plain(got), want)) return false;
  }
  const added = new Map<string, Map<string, string[]>>();
  for (const a of edit.adds) {
    const byKey = added.get(a.owner) ?? new Map<string, string[]>();
    byKey.set(a.key, [...(byKey.get(a.key) ?? []), a.id]);
    added.set(a.owner, byKey);
  }
  for (const e of before.objects.entries) {
    const got = after.objects.byKey.get(e.key.value)?.value;
    if (got === undefined) return false;
    const adds = added.get(e.key.value);
    if (adds === undefined) {
      if (!sameNode(e.value, got)) return false;
      continue;
    }
    if (e.value.kind !== 'dict' || got.kind !== 'dict') return false;
    const old = e.value;
    const newKeys = [...adds.keys()].filter((k) => !old.byKey.has(k)).length;
    if (got.entries.length !== old.entries.length + newKeys) return false;
    for (const g of got.entries) {
      const k = g.key.value;
      const was = old.byKey.get(k)?.value;
      const ids = adds.get(k);
      if (ids === undefined) {
        if (was === undefined || !sameNode(was, g.value)) return false;
        continue;
      }
      const oldItems = was === undefined ? [] : was.kind === 'array' ? was.items : null;
      if (oldItems === null || g.value.kind !== 'array' || g.value.items.length !== oldItems.length + ids.length) return false;
      const items = g.value.items;
      if (!oldItems.every((x, n) => sameNode(x, items[n]!))) return false;
      if (!ids.every((id, n) => { const it = items[oldItems.length + n]!; return it.kind === 'string' && it.value === id; })) return false;
    }
  }
  return true;
}

function plain(n: PlistNode): unknown {
  if (n.kind === 'string') return n.value;
  if (n.kind === 'data') return `<${n.hex}>`;
  if (n.kind === 'array') return n.items.map(plain);
  return Object.fromEntries(n.entries.map((e) => [e.key.value, plain(e.value)]));
}
function plainValue(v: Value): unknown {
  if ('ref' in v) return v.ref;
  if ('text' in v) return v.text;
  return Object.fromEntries(v.dict.map(([k, x]) => [k, plainValue(x)]));
}

/**
 * The project file with the test kit, the tokens package, the pinned SwiftLint plugin and the gallery states file
 * added to the app target, or null when nothing is missing. Throws IosInstallError (naming what to add by hand).
 */
export function integrateXcodeProject(pbxproj: string, i: PbxIntegration): string | null {
  const file = `${i.project}/project.pbxproj`;
  let pbx: Pbx;
  try {
    pbx = readPbx(pbxproj, file);
  } catch (err) {
    if (err instanceof IosInstallError) throw new IosInstallError(file, `${err.reason}; ${manualSteps(i)}`);
    throw err;
  }
  const edit = planEdit(pbx, i);
  if (edit.objects.length === 0 && edit.adds.length === 0) return null;
  const { text, replaced } = render(pbx, edit, (message) => {
    throw new IosInstallError(file, `${message}; ${manualSteps(i)}`);
  }, (id) => ownerName(pbx, id, i.appTarget));

  // The check: the result reads as the old graph plus exactly the planned additions, and keeps the old lines in order.
  const refuse = (why: string): never => {
    throw new IosInstallError(file, `izzy-ds could not add its packages to the project safely (${why}); ${manualSteps(i)}`);
  };
  let after: Pbx;
  try {
    after = readPbx(text, file);
  } catch (err) {
    return refuse(`the edited file does not read: ${(err as Error).message}`);
  }
  if (!matchesPlan(pbx, after!, edit)) refuse('the edited file holds more or less than the planned additions');
  const old = pbxproj.split('\n');
  let j = 0;
  for (const line of text.split('\n')) {
    while (j < old.length && replaced.has(j)) j++;
    if (j < old.length && line === old[j]) j++;
  }
  while (j < old.length && replaced.has(j)) j++;
  if (j !== old.length) refuse('an existing line would change');
  return text;
}

/** What an object the edit adds to is, for a refusal (review H22): the target, its phase, the project or a group. */
function ownerName(pbx: Pbx, id: string, appTarget: string): string {
  const o = pbx.byId.get(id);
  const kind = str(o, 'isa');
  if (id === pbx.projectId) return 'the project';
  if (kind === 'PBXNativeTarget') return `the target ${str(o, 'name') ?? id}`;
  if (kind?.endsWith('BuildPhase')) return `the ${kind} ${id} of the target ${appTarget}`;
  return `the ${kind ?? 'object'} ${id}${str(o, 'path') === undefined ? '' : ` (${str(o, 'path')})`}`;
}

/**
 * The edited text, and the old line numbers (0-based) the edit replaced (whitespace-only inline arrays made
 * multi-line). `refuse` throws for a shape the edit does not make (it adds the by-hand lines); `owner` names an object.
 */
function render(pbx: Pbx, edit: { objects: NewObject[]; adds: Add[] }, refuse: (message: string) => never, owner: (id: string) => string): { text: string; replaced: Set<number> } {
  const t = pbx.text;
  const eol = t.includes('\r\n') ? '\r\n' : '\n';
  const lineStart = (at: number) => t.lastIndexOf('\n', at - 1) + 1;
  const nextLine = (at: number) => {
    const n = t.indexOf('\n', at);
    return n === -1 ? t.length : n + 1;
  };
  const indentAt = (at: number): string | undefined => {
    const s = t.slice(lineStart(at), at);
    return /^[ \t]*$/.test(s) ? s : undefined;
  };
  const entries = pbx.objects.entries;
  const ind = (entries.length > 0 ? indentAt(entries[0]!.key.start) : undefined) ?? '\t\t';
  const unit = ind.length >= 2 && ind.length % 2 === 0 ? ind.slice(0, ind.length / 2) : '\t';
  const edits: { at: number; end: number; text: string; seq: number }[] = [];
  const replaced = new Set<number>();
  const lineNo = (at: number) => t.slice(0, at).split('\n').length - 1;
  let seq = 0;

  const value = (v: Value, inner: string): string => {
    if ('ref' in v) return `${v.ref} ${comment(v.comment)}`;
    if ('text' in v) return quote(v.text);
    return `{${eol}${v.dict.map(([k, x]) => `${inner}${unit}${k} = ${value(x, inner + unit)};${eol}`).join('')}${inner}}`;
  };
  const objectText = (o: NewObject): string => {
    if (o.oneLine) return `${ind}${o.id} ${comment(o.comment)} = {isa = ${o.isa}; ${o.fields.map(([k, v]) => `${k} = ${value(v, '')}; `).join('')}};${eol}`;
    const inner = ind + unit;
    return `${ind}${o.id} ${comment(o.comment)} = {${eol}${inner}isa = ${o.isa};${eol}${o.fields.map(([k, v]) => `${inner}${k} = ${value(v, inner)};${eol}`).join('')}${ind}};${eol}`;
  };
  const isaOf = (e: (typeof entries)[number]) => (e.value.kind === 'dict' ? str(e.value, 'isa') : undefined);

  // New objects, grouped by isa, in id order.
  const byIsa = new Map<string, NewObject[]>();
  for (const o of [...edit.objects].sort((a, b) => (a.id < b.id ? -1 : 1))) byIsa.set(o.isa, [...(byIsa.get(o.isa) ?? []), o]);
  for (const [isa, list] of [...byIsa].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const same = entries.filter((e) => isaOf(e) === isa);
    if (same.length > 0) {
      const sorted = same.every((e, k) => k === 0 || same[k - 1]!.key.value < e.key.value);
      for (const o of list) {
        const before = sorted ? same.find((e) => e.key.value > o.id) : undefined;
        edits.push({ at: before === undefined ? nextLine(same[same.length - 1]!.end) : lineStart(before.key.start), end: -1, text: objectText(o), seq: seq++ });
      }
      continue;
    }
    const body = list.map(objectText).join('');
    const after = entries.find((e) => (isaOf(e) ?? '') > isa);
    if (after !== undefined) {
      const prevEnd = entries[entries.indexOf(after) - 1]?.end ?? pbx.objects.start + 1;
      const begin = t.lastIndexOf('/* Begin ', after.key.start);
      const at = begin >= prevEnd ? lineStart(begin) : lineStart(after.key.start);
      const text = begin >= prevEnd ? `/* Begin ${isa} section */${eol}${body}/* End ${isa} section */${eol}${eol}` : body;
      edits.push({ at, end: -1, text, seq: seq++ });
    } else {
      const last = entries[entries.length - 1];
      const from = last?.end ?? pbx.objects.start + 1;
      const close = pbx.objects.end - 1;
      const endComment = t.indexOf('/* End ', from);
      const at = endComment !== -1 && endComment < close ? nextLine(endComment) : nextLine(from);
      const text = endComment !== -1 && endComment < close ? `${eol}/* Begin ${isa} section */${eol}${body}/* End ${isa} section */${eol}` : body;
      edits.push({ at, end: -1, text, seq: seq++ });
    }
  }

  // Ids appended to existing arrays, or a missing array key added in its alphabetical place.
  const groups = new Map<string, Add[]>();
  for (const a of edit.adds) groups.set(`${a.owner}\0${a.key}`, [...(groups.get(`${a.owner}\0${a.key}`) ?? []), a]);
  for (const list of groups.values()) {
    const { owner: ownerId, key } = list[0]!;
    const ownerObj = pbx.byId.get(ownerId)!;
    const item = (indent: string, a: Add) => `${indent}${a.id} ${comment(a.comment)},${eol}`;
    const entry = ownerObj.byKey.get(key);
    const keyIndent = indentAt(ownerObj.entries[0]?.key.start ?? ownerObj.start);
    if (keyIndent === undefined) refuse(`${owner(ownerId)} is written on one line (line ${lineNo(ownerObj.start) + 1}), so izzy-ds can't add ${key} to it`);
    if (entry === undefined) {
      const next = ownerObj.entries.find((e) => e.key.value !== 'isa' && e.key.value > key);
      const at = next === undefined ? nextLine(ownerObj.entries[ownerObj.entries.length - 1]!.end) : lineStart(next.key.start);
      edits.push({ at, end: -1, text: `${keyIndent}${key} = (${eol}${list.map((a) => item(keyIndent + unit, a)).join('')}${keyIndent});${eol}`, seq: seq++ });
      continue;
    }
    if (entry.value.kind !== 'array') refuse(`the ${key} of ${owner(ownerId)} (line ${lineNo(entry.key.start) + 1}) is not a list`);
    const arr = entry.value as PlistArray;
    const closeIndent = indentAt(arr.end - 1);
    if (closeIndent !== undefined) {
      // The edit changes no existing line (review H01): a last item without its comma would need one.
      const last = arr.items.at(-1);
      if (last !== undefined && !arr.trailingComma) refuse(`the last item of the ${key} of ${owner(ownerId)} (line ${lineNo(last.start) + 1}) has no comma after it, so a new item can't be added without changing that line`);
      const itemIndent = (arr.items.length > 0 ? indentAt(arr.items[0]!.start) : undefined) ?? closeIndent + unit;
      edits.push({ at: lineStart(arr.end - 1), end: -1, text: list.map((a) => item(itemIndent, a)).join(''), seq: seq++ });
      continue;
    }
    // An inline array: written out one item per line (the one change to an existing line), only when nothing but
    // whitespace is between its parentheses, so nothing can be dropped (review H02).
    if (!/^\([ \t]*\)$/.test(t.slice(arr.start, arr.end))) refuse(`the ${key} of ${owner(ownerId)} is written on one line (line ${lineNo(arr.start) + 1}) with more than spaces in it`);
    const lines = list.map((a) => item(keyIndent + unit, a)).join('');
    for (let l = lineNo(arr.start); l <= lineNo(arr.end); l++) replaced.add(l);
    edits.push({ at: arr.start, end: arr.end, text: `(${eol}${lines}${keyIndent})`, seq: seq++ });
  }

  edits.sort((a, b) => a.at - b.at || a.seq - b.seq);
  let out = '';
  let prev = 0;
  for (const e of edits) {
    out += t.slice(prev, e.at) + e.text;
    prev = e.end === -1 ? e.at : e.end;
  }
  return { text: out + t.slice(prev), replaced };
}
