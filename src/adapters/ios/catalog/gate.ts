// The String Catalog gate (Plan 5 Task 6, spec §7.3): at `pr` and `nightly`, the committed catalogs must already hold
// what a fresh extraction gives. Each run has its own folder under the cache: it copies each committed catalog there,
// builds every configured scheme with Swift string extraction into the run's own fresh DerivedData, reads from Xcode's
// build log which targets compile each catalog, syncs each copy with only those targets' .stringsdata, and reports each
// key the sync changed, each stale key and each translation gap. The committed catalogs are only read, so the gate
// can't pass by repairing them; the run folder is removed when the gate ends. Wired into the source stage by
// run-source.ts once Task 5 lands.
//
// What Xcode 27.0 does (probed 2026-12-08, evidence in the ios-adapter ledger): a plain `xcodebuild build` with
// SWIFT_EMIT_LOC_STRINGS=YES extracts every target's Swift strings, with empty catalogs too, into
// `<target>.build/Objects-normal/<arch>/*.stringsdata`; for each catalog it prints `xcstringstool compile --dry-run
// --output-directory <target>.build <catalog>` (paths unescaped); no xcodebuild switch keeps package resolution off
// the network, so the gate refuses unless every pinned package is already checked out in its own package folder.
import { readdir, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AdapterContext } from '../../../core/adapter.js';
import { expandRepoGlobs } from '../../../core/glob.js';
import {
  mkdirSafe, readBytesCapped, readTextCapped, readTextHeadSafe, removeTreeSafe, resolveInside, sha256, UnsafePathError, writeFileSafe,
} from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import type { IosDeps } from '../deps.js';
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
const TAIL_CHARS = 16 * 1024;
const LINE_CHARS = 2000;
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

/** The last lines of a stream: only its last TAIL_CHARS characters are split, and one long line is cut to LINE_CHARS. */
function tailLines(s: string): string[] {
  return s.slice(-TAIL_CHARS).split('\n').filter((l) => l.trim() !== '').map((l) => (l.length > LINE_CHARS ? `…${l.slice(-LINE_CHARS)}` : l));
}

/** A failed tool's detail: how it ended and the last lines of its output, bounded whatever the tool printed. */
export function buildFailure(what: string, r: ExecResult, minutes: number): string {
  const how = r.timedOut ? `timed out after ${minutes} min` : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
  const tail = [...tailLines(r.stdout).slice(-TAIL_LINES / 2), ...tailLines(r.stderr).slice(-TAIL_LINES / 2)].join('\n');
  return `${what} ${how}${tail === '' ? '' : `:\n${tail}`}`;
}

const COMPILE = 'xcstringstool compile --dry-run --output-directory ';

/**
 * The catalogs a build log shows Xcode compiling, each with the target folders it compiles them into, as the log spells
 * the paths. Xcode doesn't escape spaces in these lines, so a line is split where the folder (`….build`) ends and the
 * catalog (`/….xcstrings`) begins; a line that splits in more than one place is skipped, and its catalog then has no
 * owner, which the gate reports.
 */
export function catalogOwners(log: string): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const line of log.split('\n')) {
    const at = line.indexOf(COMPILE);
    if (at < 0) continue;
    const rest = line.slice(at + COMPILE.length).trimEnd();
    if (!rest.endsWith('.xcstrings')) continue;
    const splits: number[] = [];
    for (let i = rest.indexOf('.build /'); i >= 0; i = rest.indexOf('.build /', i + 1)) splits.push(i + '.build'.length);
    if (splits.length !== 1) continue;
    const dir = rest.slice(0, splits[0]);
    const catalog = rest.slice(splits[0]! + 1);
    const dirs = owners.get(catalog) ?? [];
    if (!dirs.includes(dir)) dirs.push(dir);
    owners.set(catalog, dirs);
  }
  return owners;
}

// ---- the catalogs ----

/**
 * The catalogs the translations globs name. No `.izzy-ds` folder is ever entered: the kit's holds the gate's own copies
 * and package checkouts, which are not the project's catalogs.
 */
export async function catalogFiles(root: string, globs: string[]): Promise<string[]> {
  return (await expandRepoGlobs(root, globs, [], { skipNames: ['.izzy-ds'] })).filter((p) => p.endsWith('.xcstrings'));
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

/** Why the build can't run without fetching, or undefined when every package the project pins is checked out. */
async function packagesMissing(root: string, options: IosOptions): Promise<string | undefined> {
  const container = options.workspace ?? options.project;
  const resolvedRel = options.workspace !== undefined
    ? `${options.workspace}/xcshareddata/swiftpm/Package.resolved`
    : `${options.project}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`;
  const flag = options.workspace !== undefined ? '-workspace' : '-project';
  const resolve = `\`xcodebuild -resolvePackageDependencies ${flag} ${container} -clonedSourcePackagesDirPath ${CATALOG_SOURCE_PACKAGES}\``;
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
  await sweepRuns(root); // before discovery: a stopped run's copies are gone before any glob is expanded
  const catalogs = await catalogFiles(root, translations);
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

  const missing = await packagesMissing(root, options).catch((err: unknown) => (err as Error).message);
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
    const logged = new Map<string, string[]>();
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
        return [errorUnit(buildFailure(`xcodebuild build of scheme ${b.scheme} for ${b.destination}`, r, minutes))];
      }
      for (const [catalog, dirs] of catalogOwners(r.stdout)) logged.set(catalog, [...(logged.get(catalog) ?? []), ...dirs]);
    }
    await writeTimings(root, buildMs);

    // 3. Each catalog's owner targets, from the log, as real folders inside the run's DerivedData (I02).
    const realDerived = await realpath(derivedData).catch(() => derivedData);
    const owners = new Map<string, Set<string>>();
    for (const [catalog, dirs] of logged) {
      const real = await realpath(catalog).catch(() => undefined);
      if (real === undefined) continue;
      for (const d of dirs) {
        const dir = await realpath(d).catch(() => undefined);
        if (dir === undefined || !isInside(realDerived, dir)) continue; // a package checkout's or another build's: not ours
        owners.set(real, (owners.get(real) ?? new Set()).add(dir));
      }
    }
    const ownedBy = new Map<string, string[]>();
    for (const rel of committed.keys()) {
      const dirs = [...(owners.get(await resolveInside(root, rel)) ?? [])].sort();
      if (dirs.length === 0) {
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
        results.set(rel, errorUnit(buildFailure('xcstringstool sync', sync, minutes), u));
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

async function writeTimings(root: string, ms: number): Promise<void> {
  await writeFileSafe(root, `${CATALOG_GATE_DIR}/timings.json`, `${JSON.stringify({ buildSeconds: Math.round(ms / 100) / 10 })}\n`);
}
