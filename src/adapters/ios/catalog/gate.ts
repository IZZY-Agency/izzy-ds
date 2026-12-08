// The String Catalog gate (Plan 5 Task 6, spec §7.3): at `pr` and `nightly`, the committed catalogs must already hold
// what a fresh extraction gives. The gate copies each committed catalog to the cache, builds every configured scheme
// with Swift string extraction into its own DerivedData, syncs the copies with the .stringsdata the build left, and
// reports each key the sync changed, each stale key and each translation gap. The committed catalogs are only read, so
// the gate can't pass by repairing them. Wired into the source stage by run-source.ts once Task 5 lands.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { AdapterContext } from '../../../core/adapter.js';
import { readBytesSafe, readTextCapped, readTextSafe, writeFileSafe } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { expandGlobs } from '../../../check/files.js';
import type { IosDeps } from '../deps.js';
import type { ExecResult } from '../exec.js';
import type { IosOptions } from '../options.js';
import { IosToolError, resolveDeveloperDir, toolEnv } from '../toolchain.js';
import { catalogDiff, parseXcstrings, staleKeys, untranslated, type Xcstrings } from './xcstrings.js';

export const CATALOG_GATE_DIR = '.izzy-ds/cache/ios/catalog-gate';
// The gate's own DerivedData: Task 8's builds use other settings, and their .stringsdata must never reach the sync.
export const CATALOG_DERIVED_DATA = '.izzy-ds/cache/ios/CatalogDerivedData';
export const CATALOG_BUILD_UNIT = 'ios:source:catalog-build';
export const OUT_OF_DATE_MESSAGE = 'catalog out of date — sync in Xcode and commit';
const XCRUN = '/usr/bin/xcrun';
const MAX_STRINGSDATA_BYTES = 64 * 1024 * 1024;
const TAIL_LINES = 20;
const MINUTE_MS = 60_000;

const unit = (u: string, findings: Finding[]): CheckUnitResult => ({ unit: u, scope: 'ios', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
const errorUnit = (detail: string): CheckUnitResult => ({ unit: CATALOG_BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail });

function failure(what: string, r: ExecResult, minutes: number): string {
  const how = r.timedOut ? `timed out after ${minutes} min` : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
  const tail = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => l.trim() !== '').slice(-TAIL_LINES).join('\n');
  return `${what} ${how}${tail === '' ? '' : `:\n${tail}`}`;
}

/** The .stringsdata the build left whose `source` still names a file under the root (an incremental build keeps stale ones). */
async function liveStringsdata(root: string): Promise<string[]> {
  const files = await expandGlobs(root, [`${CATALOG_DERIVED_DATA}/Build/Intermediates.noindex/**/*.stringsdata`]).catch(() => []);
  const live: string[] = [];
  for (const rel of files) {
    const { text, tooLarge } = await readTextCapped(root, rel, MAX_STRINGSDATA_BYTES).catch(() => ({ text: '', tooLarge: true }));
    if (tooLarge) continue;
    let source: unknown;
    try {
      source = (JSON.parse(text) as { source?: unknown }).source;
    } catch {
      continue;
    }
    if (typeof source !== 'string' || source === '') continue;
    const abs = path.resolve(root, source);
    const inside = path.relative(root, abs);
    if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) continue;
    if (await stat(abs).then((s) => s.isFile(), () => false)) live.push(path.join(root, rel));
  }
  return live;
}

function findingsOf(file: string, committed: Xcstrings, synced: Xcstrings, locales: string[], sourceLocale: string): Finding[] {
  const f = (rule: string, key: string, message: string): Finding => ({ rule, scope: 'ios', stage: 'source', file, symbol: key, snippet: key, message });
  return [
    ...catalogDiff(committed, synced).map((key) => f('ios/catalog-out-of-date', key, OUT_OF_DATE_MESSAGE)),
    ...staleKeys(committed).map((key) => f('ios/catalog-stale', key, `${key} is stale: no source extracts it any more`)),
    ...untranslated(committed, locales, sourceLocale).map((g) => f('ios/catalog-untranslated', g.key, `${g.key} has no translated ${g.locale} unit at ${g.path}`)),
  ];
}

export async function runCatalogGate(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<CheckUnitResult[]> {
  const { root, config, options } = ctx;
  const translations = config.platforms.ios?.translations ?? [];
  const catalogs = (await expandGlobs(root, translations)).filter((p) => p.endsWith('.xcstrings'));
  if (catalogs.length === 0) return [];

  let developerDir: string;
  try {
    developerDir = await resolveDeveloperDir(options, deps);
  } catch (err) {
    if (err instanceof IosToolError) return [errorUnit(err.message)];
    throw err;
  }
  const env = toolEnv(developerDir, deps.env);

  // 1. Copy, keeping the basename: xcstringstool sync merges by table name.
  const committed = new Map<string, Xcstrings>();
  const copies: string[] = [];
  for (const [i, rel] of catalogs.entries()) {
    const bytes = await readBytesSafe(root, rel);
    try {
      committed.set(rel, parseXcstrings(new TextDecoder().decode(bytes), rel));
    } catch (err) {
      return [errorUnit((err as Error).message)];
    }
    const copy = `${CATALOG_GATE_DIR}/${i}/${path.posix.basename(rel)}`;
    await writeFileSafe(root, copy, bytes);
    copies.push(copy);
  }

  // 2. Build each scheme and destination with Swift string extraction.
  const minutes = options.timeouts.buildMinutes;
  const project = options.workspace !== undefined ? ['-workspace', options.workspace] : ['-project', options.project];
  const xcodebuild = path.join(developerDir, 'usr/bin/xcodebuild');
  let buildMs = 0;
  for (const b of options.catalogBuilds) {
    const args = [
      'build', ...project, '-scheme', b.scheme, '-destination', b.destination, '-derivedDataPath', CATALOG_DERIVED_DATA,
      '-skipPackagePluginValidation', '-onlyUsePackageVersionsFromResolvedFile', 'SWIFT_EMIT_LOC_STRINGS=YES', 'CODE_SIGNING_ALLOWED=NO',
    ];
    const started = Date.now();
    const r = await deps.exec(xcodebuild, args, { cwd: root, env, timeoutMs: minutes * MINUTE_MS });
    buildMs += Date.now() - started;
    if (r.code !== 0 || r.timedOut || r.overflowed) {
      await writeTimings(root, buildMs);
      return [errorUnit(failure(`xcodebuild build of scheme ${b.scheme} for ${b.destination}`, r, minutes))];
    }
  }
  await writeTimings(root, buildMs);

  // 3. Sync the copies with the .stringsdata of sources that still exist.
  const stringsdata = await liveStringsdata(root);
  if (stringsdata.length === 0) {
    return [errorUnit(`the builds left no .stringsdata for an existing source under ${CATALOG_DERIVED_DATA}: is SWIFT_EMIT_LOC_STRINGS honoured by the schemes in catalogBuilds?`)];
  }
  const sync = await deps.exec(XCRUN, ['xcstringstool', 'sync', ...copies.map((c) => path.join(root, c)), '--stringsdata', ...stringsdata], {
    cwd: root, env, timeoutMs: minutes * MINUTE_MS,
  });
  if (sync.code !== 0 || sync.timedOut || sync.overflowed) return [errorUnit(failure('xcstringstool sync', sync, minutes))];

  // 4. Report, one unit per catalog.
  const units: CheckUnitResult[] = [];
  for (const [i, rel] of catalogs.entries()) {
    const u = `ios:source:catalog:${rel}`;
    let synced: Xcstrings;
    try {
      synced = parseXcstrings(await readTextSafe(root, copies[i]!), copies[i]!);
    } catch (err) {
      units.push({ unit: u, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail: `the synced copy can't be read: ${(err as Error).message}` });
      continue;
    }
    units.push(unit(u, findingsOf(rel, committed.get(rel)!, synced, config.locales, config.sourceLocale)));
  }
  return units;
}

async function writeTimings(root: string, ms: number): Promise<void> {
  await writeFileSafe(root, `${CATALOG_GATE_DIR}/timings.json`, `${JSON.stringify({ buildSeconds: Math.round(ms / 100) / 10 })}\n`);
}
