// The String Catalog gate (Plan 5 Task 6, spec §7.3): at `pr` and `nightly`, the committed catalogs must already hold
// what a fresh extraction gives. Each run has its own folder under the cache: it copies each committed catalog there,
// builds every configured scheme with Swift string extraction into the run's own fresh DerivedData, reads from Xcode's
// build log which targets compile each catalog, syncs each copy with only those targets' .stringsdata, and reports each
// key the sync changed, each stale key and each translation gap. The committed catalogs are only read, so the gate
// can't pass by repairing them; the run folder is removed when the gate ends. Wired into the source stage by
// run-source.ts once Task 5 lands.
//
// The gate builds the project, so the project's own build phases run, and write what they write, as in any build of it.
//
// So in a run that writes nothing into the project (AdapterContext.readOnly: `doctor`, issue #172) the gate makes the checks
// that only read, then reports one `not-run` unit with `requires: 'build'` instead of building.
//
// What Xcode 27.0 does (probed 2026-12-08, evidence in the ios-adapter ledger): a plain `xcodebuild build` with
// SWIFT_EMIT_LOC_STRINGS=YES extracts every target's Swift strings, with empty catalogs too, into
// `<target>.build/Objects-normal/<arch>/*.stringsdata`. For each catalog and target it prints `xcstringstool compile
// --dry-run [options] --output-directory <folder> <catalog>` (paths bare), and, when there is something to compile,
// echoes the command indented, with the paths backslash-escaped. A local Swift package compiles its catalog in the
// resource bundle's target (`<project>_<target>-b.build`) and extracts in the code target (`<target>-t.build`); the log's
// "Target dependency graph" shows the second depending on the first. No xcodebuild switch keeps package resolution off
// the network, so the gate refuses unless every pinned package is already checked out in its own package folder.
import { readdir, realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AdapterContext } from '../../../core/adapter.js';
import { sourceLinks, type SourceLink } from '../../../check/links.js';
import { walkRepo, type RepoWalk } from '../../../core/glob.js';
import {
  mkdirSafe, readBytesCapped, readTextCapped, readTextHeadSafe, removeTreeSafe, resolveInside, sha256, UnsafePathError, writeFileSafe,
} from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { cliCommand } from '../../../lifecycle/package.js';
import { shellWord } from '../../../lifecycle/shell.js';
import type { IosDeps } from '../deps.js';
import { clean, clipEnd, clipStart, ownOf, setsVariable, type Own } from '../tool-output.js';
import type { ExecResult } from '../exec.js';
import type { IosOptions } from '../options.js';
import { IosToolError, PINNED_XCODE, resolveDeveloperDir, toolEnv } from '../toolchain.js';
import { CatalogError, catalogDiff, parseXcstrings, sourceLanguageMismatch, staleKeys, untranslated, type Xcstrings } from './xcstrings.js';

export const CATALOG_GATE_DIR = '.izzy-ds/cache/ios/catalog-gate';
// Where the gate's builds expect the project's Swift packages, already checked out: one fixed folder, so a developer
// resolves once (the command the gate prints) and every run's fresh DerivedData finds them without fetching.
export const CATALOG_SOURCE_PACKAGES = '.izzy-ds/cache/ios/CatalogSourcePackages';
export const CATALOG_BUILD_UNIT = 'ios:source:catalog-build';
export const OUT_OF_DATE_MESSAGE = 'catalog out of date — sync in Xcode and commit';
const XCRUN = '/usr/bin/xcrun';
const MAX_CATALOG_BYTES = 64 * 1024 * 1024;
const MAX_STRINGSDATA_BYTES = 64 * 1024 * 1024;
const MAX_PACKAGE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_PBXPROJ_BYTES = 64 * 1024 * 1024;
const LINE_BYTES = 2000;
const TAIL_LINES = 20;
const MINUTE_MS = 60_000;

const catalogUnit = (rel: string) => `ios:source:catalog:${rel}`;
const unit = (u: string, findings: Finding[]): CheckUnitResult => ({ unit: u, scope: 'ios', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
const errorUnit = (detail: string, u = CATALOG_BUILD_UNIT): CheckUnitResult => ({ unit: u, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail });
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;
const isInside = (dir: string, p: string) => {
  const r = path.relative(dir, p);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
};

/**
 * The last lines of a stream, read from its end a whole line at a time: each is cleaned before it is cut to LINE_BYTES,
 * and a line that sets a variable is passed over.
 */
function tailLines(s: string, own: Own): string[] {
  const lines: string[] = [];
  for (let end = s.length; end > 0 && lines.length < TAIL_LINES / 2;) {
    const start = s.lastIndexOf('\n', end - 1) + 1;
    const line = s.slice(start, end);
    end = start - 1;
    if (line.trim() !== '' && !setsVariable(line)) lines.push(clipStart(clean(line, own), LINE_BYTES));
  }
  return lines.reverse();
}

/**
 * A failed tool's detail: how it ended and the last lines of its output, bounded whatever the tool printed, and without
 * what is this machine's or a variable's (tool-output.ts).
 */
export function buildFailure(what: string, r: ExecResult, minutes: number, own: Own): string {
  const how = r.timedOut ? `timed out after ${minutes} min` : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
  const tail = [...tailLines(r.stdout, own), ...tailLines(r.stderr, own)].join('\n');
  return `${what} ${how}${tail === '' ? '' : `:\n${tail}`}`;
}

// ---- which targets own a catalog (I02) ----

const COMPILE = /xcstringstool compile(?= |$)/;
const OUTPUT = ' --output-directory ';
// Longer than two paths of macOS's PATH_MAX, escaped: such a line is not read, and so is an error.
const MAX_RECORD_CHARS = 16 * 1024;

export interface CompileRecord {
  line: string;
  /** Each way the line reads as a folder and a catalog: paths hold spaces, so only the disk can tell which one it is. */
  splits: { dir: string; catalog: string }[];
}

/** Every line of a build log that names `xcstringstool compile`, whatever options it has. */
export function compileRecords(log: string): CompileRecord[] {
  const records: CompileRecord[] = [];
  for (const raw of log.split('\n')) {
    const line = raw.trimEnd();
    if (!COMPILE.test(line)) continue;
    const splits: CompileRecord['splits'] = [];
    // An indented line is the echo of the command, escaped for a shell; the others hold the paths as they are.
    const text = line.length > MAX_RECORD_CHARS ? '' : /^\s/.test(line) ? line.replace(/\\(.)/g, '$1') : line;
    const at = text.indexOf(OUTPUT);
    if (at >= 0) {
      const rest = text.slice(at + OUTPUT.length);
      for (let i = rest.indexOf(' /'); i >= 0; i = rest.indexOf(' /', i + 1)) {
        if (rest.endsWith('.xcstrings')) splits.push({ dir: rest.slice(0, i), catalog: rest.slice(i + 1) });
      }
    }
    records.push({ line, splits });
  }
  return records;
}

/** The one reading of a record whose folder is in this run's DerivedData and whose catalog is a file, or undefined. */
async function resolveRecord(record: CompileRecord, realDerived: string): Promise<{ dir: string; catalog: string } | undefined> {
  const found: { dir: string; catalog: string }[] = [];
  for (const split of record.splits) {
    try {
      const dir = await realpath(split.dir);
      const catalog = await realpath(split.catalog);
      if (isInside(realDerived, dir) && (await stat(dir)).isDirectory() && (await stat(catalog)).isFile()) found.push({ dir, catalog });
    } catch {
      // not a path on this disk: not this reading
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

const targetKey = (project: string, target: string) => `${project}\n${target}`;

/** Each target's dependencies inside its own project, as the log's "Target dependency graph" lists them. */
function addDependencies(graph: Map<string, Set<string>>, log: string): void {
  let from: { project: string; target: string } | undefined;
  for (const line of log.split('\n')) {
    const target = /^\s+Target '(.+)' in project '(.+)'(?: \(no dependencies\))?\s*$/.exec(line);
    if (target !== null) {
      from = { target: target[1]!, project: target[2]! };
      continue;
    }
    const on = /^\s+➜ Explicit dependency on target '(.+)' in project '(.+)'\s*$/.exec(line);
    if (on === null || from === undefined || on[2] !== from.project) continue;
    const key = targetKey(from.project, from.target);
    graph.set(key, (graph.get(key) ?? new Set()).add(on[1]!));
  }
}

const BUNDLE_DIR = /^(.+)-b\.build$/;

/**
 * The folder of the code target that extracts a local package's strings, for the folder of the resource bundle that
 * compiles its catalog: the bundle is `<project>_<target>`, the graph shows that target depending on it, and the two
 * folders are siblings. Undefined when the build doesn't show all three.
 */
async function codeFolderOf(bundleDir: string, graph: Map<string, Set<string>>): Promise<string | undefined> {
  const bundle = BUNDLE_DIR.exec(path.basename(bundleDir))![1]!;
  const project = path.basename(path.dirname(path.dirname(bundleDir))).replace(/\.build$/, '');
  if (!bundle.startsWith(`${project}_`)) return undefined;
  const target = bundle.slice(project.length + 1);
  if (graph.get(targetKey(project, target))?.has(bundle) !== true) return undefined;
  const dir = path.join(path.dirname(bundleDir), `${target}-t.build`);
  return (await stat(dir).then((s) => s.isDirectory(), () => false)) ? dir : undefined;
}

// ---- the catalogs ----

/** A String Catalog of the project's own, by its path: none in a folder catalogFiles never enters. */
export const isCatalog = (p: string): boolean => p.endsWith('.xcstrings') && !p.split('/').some((seg) => seg === '.izzy-ds' || seg === 'node_modules');

/**
 * The catalogs the translations globs name, what the walk could not look at, and the links it did not follow. No `.izzy-ds`
 * folder is ever entered: the kit's holds the gate's own copies and package checkouts, which are not the project's catalogs.
 */
export async function catalogFiles(root: string, globs: string[], run?: object): Promise<Pick<RepoWalk, 'files' | 'gaps'> & { links: SourceLink[] }> {
  const { files, links, linkedFolders, gaps } = await walkRepo(root, globs, [], { skipNames: ['.izzy-ds'], keep: isCatalog, endings: ['.xcstrings'], linkedFolders: true, run });
  return { files, gaps, links: sourceLinks(links, linkedFolders) };
}

// ---- the run folder ----

// A run folder's name: this host (a hash of its name), the izzy-ds process, and a random part, so two runs in one
// checkout never share one; the web rendered stage names its runs the same way.
const hostTag = () => sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);
const RUN_NAME = /^run-([0-9a-f]{8})-([0-9]+)-[0-9a-f]{8}$/;
const processGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return codeOf(err) === 'ESRCH';
  }
};

/** Whether no part of the gate's folder is a link: the gate never lists, removes or writes through one. */
async function gateFolderIsPlain(root: string): Promise<boolean> {
  try {
    return (await resolveInside(root, CATALOG_GATE_DIR)) === path.join(await realpath(root), CATALOG_GATE_DIR);
  } catch (err) {
    if (err instanceof UnsafePathError) return false;
    throw err;
  }
}

/** Removes the run folders of this host's stopped runs (a signal or a crash ends izzy-ds before its `finally`). */
async function sweepRuns(root: string): Promise<void> {
  if (!(await gateFolderIsPlain(root))) return;
  let names: string[];
  try {
    names = await readdir(await resolveInside(root, CATALOG_GATE_DIR));
  } catch {
    return; // no gate folder yet: nothing of its own to sweep
  }
  const host = hostTag();
  for (const name of names) {
    const m = RUN_NAME.exec(name);
    if (m === null || m[1] !== host || !processGone(Number(m[2]))) continue;
    await removeTreeSafe(root, `${CATALOG_GATE_DIR}/${name}`).catch(() => undefined); // another run swept it: left
  }
}

/** Makes each missing folder of `rel`, one at a time, through mkdirSafe. */
async function mkdirs(root: string, rel: string): Promise<void> {
  let cur = '';
  for (const part of rel.split('/')) {
    cur = cur === '' ? part : `${cur}/${part}`;
    await mkdirSafe(root, cur).catch((err: unknown) => {
      if (codeOf(err) !== 'EEXIST') throw err;
    });
  }
}

// ---- packages (I07) ----

interface Pin { identity: string; revision: string | undefined }

function pinsOf(doc: unknown): Pin[] | undefined {
  if (!isRecord(doc)) return undefined;
  const v1 = isRecord(doc.object) ? doc.object.pins : undefined;
  const list = Array.isArray(doc.pins) ? doc.pins : Array.isArray(v1) ? v1 : undefined;
  if (list === undefined) return undefined;
  return list.filter(isRecord).map((p) => {
    const url = typeof p.repositoryURL === 'string' ? p.repositoryURL : '';
    const identity = typeof p.identity === 'string' ? p.identity : (url.split('/').at(-1) ?? '').replace(/\.git$/, '').toLowerCase();
    const revision = isRecord(p.state) && typeof p.state.revision === 'string' ? p.state.revision : undefined;
    return { identity, revision };
  });
}

/**
 * The command that checks out every package the project pins into `CATALOG_SOURCE_PACKAGES`, each word shell-quoted:
 * the gate's refusal prints it and the installed CI workflow runs it before the check (#147), so the two can't differ.
 * xcodebuild takes a workspace only with a scheme (Xcode 27.0), here the first the gate builds.
 *
 * `pinnedOnly` (CI, #149 review 8) adds `-onlyUsePackageVersionsFromResolvedFile`: probed on Xcode 27.0, it exits 74 when
 * `Package.resolved` is missing ("a resolved file is required") or out of date ("an out-of-date resolved file was
 * detected"), and leaves a valid one byte for byte, so CI builds what the commit pins. A developer's resolve has no such
 * switch: it is how the file is made.
 */
export function catalogResolveCommand(options: Pick<IosOptions, 'project' | 'workspace' | 'catalogBuilds'>, o: { pinnedOnly?: boolean } = {}): string {
  return [
    'xcodebuild', '-resolvePackageDependencies',
    ...(options.workspace !== undefined ? ['-workspace', options.workspace, '-scheme', options.catalogBuilds[0]!.scheme] : ['-project', options.project]),
    '-clonedSourcePackagesDirPath', CATALOG_SOURCE_PACKAGES,
    ...(o.pinnedOnly === true ? ['-onlyUsePackageVersionsFromResolvedFile'] : []),
  ].map(shellWord).join(' ');
}

/**
 * `catalogResolveCommand` run with this Xcode, as a developer pastes it into fish, zsh or bash (`env` sets the developer
 * dir in all three): the gate's refusal and setup's next line print it.
 */
function catalogResolveShell(developerDir: string, options: Pick<IosOptions, 'project' | 'workspace' | 'catalogBuilds'>): string {
  return `env DEVELOPER_DIR=${shellWord(developerDir)} ${catalogResolveCommand(options)}`;
}

/** Setup's next line for a developer's Mac (#147): the gate never fetches, so the first check needs the packages. */
export function catalogNext(developerDir: string, options: Pick<IosOptions, 'project' | 'workspace' | 'catalogBuilds'>): string {
  return 'If the app has a String Catalog (.xcstrings), the check builds it offline from the packages the app pins, checked out in ' +
    `${CATALOG_SOURCE_PACKAGES}: before the first check on this Mac, and again after Package.resolved changes, run ` +
    `\`${catalogResolveShell(developerDir, options)}\` from the repository root. The iOS CI workflow runs the same before each check.`;
}

/** Why the build can't run without fetching, or undefined when every package the project pins is checked out. */
async function packagesMissing(root: string, options: IosOptions, developerDir: string): Promise<string | undefined> {
  const resolvedRel = options.workspace !== undefined
    ? `${options.workspace}/xcshareddata/swiftpm/Package.resolved`
    : `${options.project}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`;
  const resolve = `\`${catalogResolveShell(developerDir, options)}\``;
  const read = async (rel: string, max: number): Promise<string | undefined> => {
    try {
      const { text, tooLarge } = await readTextCapped(root, rel, max);
      if (tooLarge) throw new Error(`${rel} is larger than ${max / 1024 / 1024} MiB`);
      return text;
    } catch (err) {
      if (codeOf(err) === 'ENOENT') return undefined;
      throw err;
    }
  };
  const resolved = await read(resolvedRel, MAX_PACKAGE_FILE_BYTES);
  if (resolved === undefined) {
    const pbx = await readTextHeadSafe(root, `${options.project}/project.pbxproj`, MAX_PBXPROJ_BYTES).catch(() => '');
    if (!pbx.includes('XCRemoteSwiftPackageReference')) return undefined;
    return `${options.project} uses a remote Swift package but ${resolvedRel} doesn't exist, so the gate can't tell which checkout to build without fetching. Run ${resolve} from the repository root, commit the Package.resolved it writes, and run the check again`;
  }
  let pins: Pin[] | undefined;
  try {
    pins = pinsOf(JSON.parse(resolved));
  } catch {
    pins = undefined;
  }
  if (pins === undefined) return `${resolvedRel} is not a Package.resolved izzy-ds can read`;
  if (pins.length === 0) return undefined;
  const stateText = await read(`${CATALOG_SOURCE_PACKAGES}/workspace-state.json`, MAX_PACKAGE_FILE_BYTES);
  let deps: Record<string, unknown>[] = [];
  try {
    const state: unknown = stateText === undefined ? undefined : JSON.parse(stateText);
    const list = isRecord(state) && isRecord(state.object) ? state.object.dependencies : undefined;
    deps = Array.isArray(list) ? list.filter(isRecord) : [];
  } catch {
    deps = [];
  }
  const missing: string[] = [];
  for (const pin of pins) {
    const dep = deps.find((d) => isRecord(d.packageRef) && d.packageRef.identity === pin.identity);
    const checkout = dep !== undefined && isRecord(dep.state) && isRecord(dep.state.checkoutState) ? dep.state.checkoutState.revision : undefined;
    const subpath = typeof dep?.subpath === 'string' ? dep.subpath : undefined;
    let there = false;
    if (pin.revision !== undefined && checkout === pin.revision && subpath !== undefined && !subpath.includes('..')) {
      there = await resolveInside(root, `${CATALOG_SOURCE_PACKAGES}/checkouts/${subpath}`)
        .then((abs) => readdir(abs))
        .then(() => true, () => false);
    }
    if (!there) missing.push(pin.identity);
  }
  if (missing.length === 0) return undefined;
  return `the packages ${missing.join(', ')} pinned in ${resolvedRel} are not checked out at their pinned revision in ${CATALOG_SOURCE_PACKAGES}, and the gate never fetches. Run ${resolve} from the repository root, then run the check again`;
}

// ---- the extraction files (I09, I21) ----

/** The .stringsdata of one catalog's owner target folders whose source still exists inside the root, or an error. */
async function extractionOf(root: string, realRoot: string, dirs: string[]): Promise<{ files: string[] } | { error: string }> {
  const files: string[] = [];
  for (const dir of dirs) {
    const objects = path.join(dir, 'Objects-normal');
    let arches: string[];
    try {
      arches = (await readdir(objects, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch (err) {
      if (codeOf(err) === 'ENOENT') continue;
      throw err;
    }
    for (const arch of arches) {
      const names = (await readdir(path.join(objects, arch))).filter((n) => n.endsWith('.stringsdata')).sort();
      for (const name of names) {
        const abs = path.join(objects, arch, name);
        const rel = path.relative(realRoot, abs).split(path.sep).join('/');
        let text: string;
        try {
          const r = await readTextCapped(root, rel, MAX_STRINGSDATA_BYTES);
          if (r.tooLarge) return { error: `the extraction file ${rel} is larger than ${MAX_STRINGSDATA_BYTES / 1024 / 1024} MiB` };
          text = r.text;
        } catch (err) {
          return { error: `the extraction file ${rel} can't be read: ${(err as Error).message}` };
        }
        let source: unknown;
        try {
          const doc: unknown = JSON.parse(text);
          source = isRecord(doc) ? doc.source : undefined;
        } catch {
          return { error: `the extraction file ${rel} is not valid JSON` };
        }
        if (typeof source !== 'string' || source === '') return { error: `the extraction file ${rel} names no source` };
        let real: string;
        try {
          real = await realpath(path.resolve(realRoot, source));
        } catch (err) {
          if (codeOf(err) === 'ENOENT') continue; // the source is gone: what it extracted no longer counts
          return { error: `the source ${source} of the extraction file ${rel} can't be resolved: ${(err as Error).message}` };
        }
        if (!isInside(realRoot, real)) continue; // outside the repository: not the project's source
        files.push(abs);
      }
    }
  }
  return { files };
}

function findingsOf(file: string, committed: Xcstrings, synced: Xcstrings, locales: string[], sourceLocale: string): Finding[] {
  const f = (rule: string, key: string, message: string): Finding => ({ rule, scope: 'ios', stage: 'source', file, symbol: key, snippet: key, message });
  const mismatch = sourceLanguageMismatch(committed, sourceLocale);
  return [
    ...(mismatch === undefined ? [] : [f('ios/catalog-source-language', mismatch, `the catalog's sourceLanguage is ${mismatch}, but the project's sourceLocale is ${sourceLocale}`)]),
    ...catalogDiff(committed, synced).map((key) => f('ios/catalog-out-of-date', key, OUT_OF_DATE_MESSAGE)),
    ...staleKeys(committed).map((key) => f('ios/catalog-stale', key, `${key} is stale: no source extracts it any more`)),
    // A catalog in another source language gets no translation verdict: which locale is the source is the finding.
    ...(mismatch !== undefined ? [] : untranslated(committed, locales, sourceLocale).map((g) => f('ios/catalog-untranslated', g.key, `${g.key} has no translated ${g.locale} unit at ${g.path}`))),
  ];
}

async function readCatalog(root: string, rel: string): Promise<{ bytes: Uint8Array; doc: Xcstrings }> {
  const { bytes, tooLarge } = await readBytesCapped(root, rel, MAX_CATALOG_BYTES);
  if (tooLarge) throw new CatalogError(rel, `is larger than ${MAX_CATALOG_BYTES / 1024 / 1024} MiB`);
  return { bytes, doc: parseXcstrings(new TextDecoder().decode(bytes), rel) };
}

export async function runCatalogGate(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<CheckUnitResult[]> {
  const { root, config, options } = ctx;
  const translations = config.platforms.ios?.translations ?? [];
  if (!ctx.readOnly) await sweepRuns(root); // before discovery: a stopped run's copies are gone before any glob is expanded
  // gaps and links: the copy rules of this same stage (source/copy.ts) walk these globs in every run that gets here, and the
  // stage names each
  const { files: catalogs } = await catalogFiles(root, translations);
  if (catalogs.length === 0) return [];
  if (deps.os !== 'darwin') {
    return [errorUnit(`the String Catalog gate builds with Xcode, which runs only on macOS (${catalogs.length} catalog${catalogs.length === 1 ? '' : 's'} match the translations globs)`)];
  }

  // Every path xcodebuild gets is resolved inside the real root first (I09).
  let realRoot: string;
  let container: string;
  let packages: string;
  try {
    realRoot = await realpath(root);
    container = await resolveInside(root, options.workspace ?? options.project);
    packages = await resolveInside(root, CATALOG_SOURCE_PACKAGES);
  } catch (err) {
    if (err instanceof UnsafePathError) return [errorUnit(err.message)];
    throw err;
  }
  if (!(await gateFolderIsPlain(root))) {
    return [errorUnit(`${CATALOG_GATE_DIR} is or leads through a link, and the gate never removes or writes through one. Remove the link and run the check again`)];
  }

  let developerDir: string;
  try {
    developerDir = await resolveDeveloperDir(options, deps);
  } catch (err) {
    if (err instanceof IosToolError) return [errorUnit(err.message)];
    throw err;
  }
  const env = toolEnv(developerDir, deps.env);
  const own = ownOf([await realpath(root).catch(() => root), root], env);

  const missing = await packagesMissing(root, options, developerDir).catch((err: unknown) => (err as Error).message);
  if (missing !== undefined) return [errorUnit(missing)];

  // The committed catalogs, read capped; one that can't be read is its own error unit and the others go on (I22).
  const results = new Map<string, CheckUnitResult>();
  const committed = new Map<string, { bytes: Uint8Array; doc: Xcstrings; index: number }>();
  for (const [index, rel] of catalogs.entries()) {
    try {
      committed.set(rel, { ...(await readCatalog(root, rel)), index });
    } catch (err) {
      if (!(err instanceof CatalogError) && !(err instanceof UnsafePathError)) throw err;
      results.set(rel, errorUnit(err.message, catalogUnit(rel)));
    }
  }
  const ordered = () => catalogs.map((rel) => results.get(rel)!);
  if (committed.size === 0) return ordered();
  if (ctx.readOnly) {
    const n = committed.size;
    const detail =
      `the String Catalog gate builds the project with Xcode, which writes into it, and this run writes nothing there ` +
      `(${n} catalog${n === 1 ? '' : 's'} not compared); run ${await cliCommand(root, config.packageDir)} check`;
    const notBuilt: CheckUnitResult = { unit: CATALOG_BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail, requires: 'build' };
    return [notBuilt, ...results.values()];
  }

  const run = `${CATALOG_GATE_DIR}/run-${hostTag()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  await mkdirs(root, CATALOG_GATE_DIR);
  await mkdirSafe(root, run);
  try {
    const runAbs = await resolveInside(root, run);
    if (!isInside(path.join(realRoot, CATALOG_GATE_DIR), runAbs)) return [errorUnit(`the gate's run folder ${run} does not resolve inside ${CATALOG_GATE_DIR}`)];

    // 1. Copy, keeping the basename (xcstringstool sync merges by table name), each into a folder of its own (I08).
    const copies = new Map<string, string>();
    for (const [rel, c] of committed) {
      const copy = `${run}/copies/${c.index}/${path.posix.basename(rel)}`;
      await writeFileSafe(root, copy, c.bytes);
      const copyAbs = await resolveInside(root, copy);
      if (path.dirname(copyAbs) === path.dirname(await resolveInside(root, rel))) {
        return [errorUnit(`the working copy of ${rel} resolves into the catalog's own folder`)];
      }
      copies.set(rel, copyAbs);
    }

    // 2. Build each scheme and destination with Swift string extraction into the run's fresh DerivedData (I01, I07).
    const derivedData = path.join(runAbs, 'DerivedData');
    const minutes = options.timeouts.buildMinutes;
    const xcodebuild = path.join(developerDir, 'usr/bin/xcodebuild');
    const records: CompileRecord[] = [];
    const graph = new Map<string, Set<string>>();
    let buildMs = 0;
    for (const b of options.catalogBuilds) {
      const args = [
        'build', options.workspace !== undefined ? '-workspace' : '-project', container, '-scheme', b.scheme, '-destination', b.destination,
        '-derivedDataPath', derivedData, '-clonedSourcePackagesDirPath', packages,
        '-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile', '-skipPackageUpdates', '-skipPackagePluginValidation',
        'SWIFT_EMIT_LOC_STRINGS=YES', 'CODE_SIGNING_ALLOWED=NO',
      ];
      const started = Date.now();
      const r = await deps.exec(xcodebuild, args, { cwd: root, env, timeoutMs: minutes * MINUTE_MS });
      buildMs += Date.now() - started;
      if (r.code !== 0 || r.timedOut || r.overflowed) {
        await writeTimings(root, buildMs);
        return [errorUnit(buildFailure(`xcodebuild build of scheme ${b.scheme} for ${b.destination}`, r, minutes, own))];
      }
      for (const record of compileRecords(r.stdout)) records.push(record);
      addDependencies(graph, r.stdout);
    }
    await writeTimings(root, buildMs);

    // 3. Each catalog's owner targets, from the log, as real folders inside the run's DerivedData (I02). A line the gate
    //    can't read could be any catalog's owner, so no catalog is judged on the others.
    const realDerived = await realpath(derivedData).catch(() => derivedData);
    const owners = new Map<string, Set<string>>();
    const unjudged = new Map<string, string>(); // a local package's catalog → the resource bundle with no code target
    for (const record of records) {
      const read = await resolveRecord(record, realDerived);
      if (read === undefined) {
        const line = clipEnd(clean(record.line, own), LINE_BYTES);
        return [errorUnit(`the build log of Xcode names "xcstringstool compile" on a line the gate can't read as a folder of its own build and a catalog, so it can't tell which targets own each catalog (it knows the lines of Xcode ${PINNED_XCODE}):\n${line}`)];
      }
      let dir: string | undefined = read.dir;
      if (BUNDLE_DIR.test(path.basename(dir))) {
        dir = await codeFolderOf(read.dir, graph);
        if (dir === undefined) unjudged.set(read.catalog, BUNDLE_DIR.exec(path.basename(read.dir))![1]!);
      }
      if (dir !== undefined) owners.set(read.catalog, (owners.get(read.catalog) ?? new Set()).add(dir));
    }
    const ownedBy = new Map<string, string[]>();
    for (const rel of committed.keys()) {
      const abs = await resolveInside(root, rel);
      const bundle = unjudged.get(abs);
      const dirs = [...(owners.get(abs) ?? [])].sort();
      if (bundle !== undefined) {
        results.set(rel, errorUnit(`${rel} is a catalog of a local Swift package, which this version can't judge here: the build doesn't show which target's strings belong to its resource bundle ${bundle}`, catalogUnit(rel)));
      } else if (dirs.length === 0) {
        results.set(rel, errorUnit(`no build in catalogBuilds compiles ${rel}: Xcode ${PINNED_XCODE}'s build log has no "xcstringstool compile" line for it, so the gate can't tell which target's strings belong in it`, catalogUnit(rel)));
      } else {
        ownedBy.set(rel, dirs);
      }
    }
    // Two catalogs of one table in one target: xcstringstool can't tell which of them a key belongs to.
    for (const [rel, dirs] of ownedBy) {
      const same = [...ownedBy].filter(([o, od]) => o !== rel && path.posix.basename(o) === path.posix.basename(rel) && od.some((d) => dirs.includes(d))).map(([o]) => o);
      if (same.length > 0) {
        results.set(rel, errorUnit(`${[rel, ...same].sort().join(' and ')} are tables of one name in one target, so the gate can't tell which of them a key belongs to`, catalogUnit(rel)));
      }
    }

    // 4. Sync each copy with its owners' extraction, then report.
    for (const [rel, dirs] of ownedBy) {
      if (results.has(rel)) continue;
      const u = catalogUnit(rel);
      const found = await extractionOf(root, realRoot, dirs);
      if ('error' in found) {
        results.set(rel, errorUnit(found.error, u));
        continue;
      }
      if (found.files.length === 0) {
        const where = dirs.map((d) => path.relative(realRoot, d).split(path.sep).join('/')).join(', ');
        results.set(rel, errorUnit(`the build left no .stringsdata for a source in the repository in ${where}, the target folders that compile ${rel}, so the gate can't tell what they extract`, u));
        continue;
      }
      const copy = copies.get(rel)!;
      const sync = await deps.exec(XCRUN, ['xcstringstool', 'sync', copy, '--stringsdata', ...found.files], { cwd: root, env, timeoutMs: minutes * MINUTE_MS });
      if (sync.code !== 0 || sync.timedOut || sync.overflowed) {
        results.set(rel, errorUnit(buildFailure('xcstringstool sync', sync, minutes, own), u));
        continue;
      }
      let synced: Xcstrings;
      try {
        synced = (await readCatalog(root, path.relative(realRoot, copy).split(path.sep).join('/'))).doc;
      } catch (err) {
        results.set(rel, errorUnit(`the synced copy can't be read: ${(err as Error).message}`, u));
        continue;
      }
      results.set(rel, unit(u, findingsOf(rel, committed.get(rel)!.doc, synced, config.locales, config.sourceLocale)));
    }
    return ordered();
  } finally {
    await removeTreeSafe(root, run).catch(() => undefined); // left only if it can't be: the next run's sweep takes it
  }
}

/** Best effort: a note of the build's time that can't be written never replaces the build's own result. */
async function writeTimings(root: string, ms: number): Promise<void> {
  await writeFileSafe(root, `${CATALOG_GATE_DIR}/timings.json`, `${JSON.stringify({ buildSeconds: Math.round(ms / 100) / 10 })}\n`).catch(() => undefined);
}
