// File ownership (spec §9.3): which class a path is in, and which plan steps each command may make on it. This is
// the gate between a planner (or a hand-edited plan.json) and the user's files: finalizePlan and applyPlan (Task 3)
// both check a plan's steps with assertPlanAllowed, so the two can never drift.
import { Buffer } from 'node:buffer';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_PATH, ConfigError, parseConfig, type Config } from '../../core/config.js';
import { HOME_DIR, OUTPUT_DIR, homeLayout } from '../../core/layout.js';
import { REGISTRY_PATH, RegistryError, loadRegistry } from '../../core/registry.js';
import { UnsafePathError, isRepoPath, readBytesSafe, readTextSafe, resolveInside, sha256, toRepoPath } from '../../core/safe-fs.js';
import type { Owner } from '../../core/seams.js';
import { MAX_JSON_DEPTH, lenientJsonText, prettyJson, readJsonSource, readJsonSpans, sameJsonNode, type JsonNode, type JsonSpan } from '../json.js';
import { BlockError, upsertBlock } from './blocks.js';
import { escapeControls } from './diff.js';
import type { Journal } from './journal.js';
import { loadManifest, type KitManifest } from './manifest.js';
import { directoryInTheWay, fold, isDirectoryRead, inClassGlob, inKitSkillDir, KIT_SKILL_DIRS, isAgentConfigPath, isKitAuthoredPath, isLineKind, isProjectEditPath, isStatePath, isWatchedPath, protectedKind, type ProtectedKind } from './paths.js';
import { mergePlatformPatch } from './platform-patch.js';
import { ONLY_WRITE } from './run.js';
import { PlanError, type ApplyStep, type LifecycleCommand, type Reversal } from './types.js';
import { codeOf, isMissing } from '../errno.js';
import { consumerCopies } from '../consumer-copies.js';

export type PathClass = Owner | 'state' | 'build-only';
export interface Ownership {
  // manifestKey: the path a manifest entry is looked up by, when it differs from the path classed (a step's spelled
  // path, while its real path through a symlinked directory is classed)
  classify(path: string, manifestKey?: string): PathClass;
  readonly role: Config['role']; // 'both' when there is no config
  readonly packageDir: string; // config.packageDir; '.' when there is no config
}

export class OwnershipError extends Error {
  readonly path: string;
  readonly command: LifecycleCommand;
  readonly rule: string;
  constructor(path: string, command: LifecycleCommand, rule: string, message: string) {
    super(message);
    this.name = 'OwnershipError';
    this.path = path;
    this.command = command;
    this.rule = rule;
  }
}

// A substring of every packageDir's izzy-ds hook entry path (Task 5).
export const IZZY_HOOK_MARKER = 'node_modules/izzy-ds/dist/cli/index.js';
// 'package.json' is matched at '<config.packageDir>/package.json'
export const DEPENDENCY_MANIFESTS: readonly string[] = ['package.json', 'gradle/libs.versions.toml'];
export const HOOK_HOSTS: readonly string[] = ['.claude/settings.json', '.codex/hooks.json'];
export const SCHEMA_BEARING: readonly string[] = ['.izzy-ds/config.json', 'specs/**/*.md'];

const ROOT = homeLayout({ role: 'both' });
// A consumer's generated copies of the home's files (spec §9.4): only `sync` writes them, at the root and, with
// packageDir below the root, DESIGN.md and the sidecar beside it too (consumerCopies, PR #21 review).
const consumerCopyPaths = (packageDir: string): string[] => consumerCopies({ packageDir }).map((c) => c.at);
// In a home or both repo only `izzy-ds build` writes these (Plan 1): they mix generated parts with project prose
// and impeccable's sidecar sections.
const BUILD_ONLY: readonly string[] = [ROOT.design, ROOT.sidecar];
/**
 * Every path a plan task creates as a kit file, taken from the plan text (round 7: derive, don't trust). These are the
 * kit class, and the only paths a manifest entry can make kit (a spelled path whose real path lies elsewhere). Exact
 * case; `*` within a segment and `**` as a whole segment are wildcards, brackets are literal (route parameters), and
 * `{packageDir}/` is config.packageDir (nothing for '.').
 */
export const KIT_CREATE_GLOBS: readonly string[] = [
  ...KIT_SKILL_DIRS.map((d) => `${d}/**`), // Plan 3 Task 5: the skill copies, one per agent (paths.ts SKILL_DIRS)
  '.github/workflows/izzy-ds.yml', // Plan 3 Task 6: CI_WORKFLOW_PATH
  '.izzy-ds/templates/specs/component.md', // Plan 3 Task 12 step 3: spec-template copies
  '.izzy-ds/templates/specs/pattern.md', // Plan 3 Task 12 step 3
  '.izzy-ds/web/playwright.config.mjs', // Plan 4 Task 12: kitWebFiles' runner files, at the repo root
  '.izzy-ds/web/rendered.spec.mjs', // Plan 4 Task 12
  '{packageDir}/izzy-ds.stylelint.config.mjs', // Plan 4 Task 15 step 2: editor config
  '{packageDir}/izzy-ds.eslint.config.mjs', // Plan 4 Task 15 step 2: editor config
  '{packageDir}/.storybook/izzy-ds.decorator.tsx', // Plan 4 Task 15 step 2: Storybook decorator
  '{packageDir}/src/pages/[locale]/izzy-ds/states/[component]/[state].astro', // Plan 4 Task 15 step 4: Astro states route
  '{packageDir}/src/pages/izzy-ds/states/index.json.ts', // Plan 4 Task 15 step 4: Astro states index
  '{packageDir}/izzy-ds-states.html', // Plan 4 Task 15 step 4: React/Vite states entry
  '{packageDir}/src/izzy-ds/states-main.tsx', // Plan 4 Task 15 step 4: React/Vite states entry
  '.github/workflows/izzy-ds-web.yml', // Plan 4 Task 15 step 7: web CI workflow
  '.izzy-ds/ios/IzzyDSTestKit/**', // Plan 5 Task 10 step 1: test kit
  '.izzy-ds/ios/tools/Package.swift', // Plan 5 Task 10 step 2: tools package
  '.izzy-ds/ios/swiftlint.yml', // Plan 5 Task 10 step 3: kit SwiftLint config
  '.github/workflows/izzy-ds-ios.yml', // Plan 5 Task 10 step 8: iOS CI workflow
  '.izzy-ds/android/**', // Plan 6 Task 11 step 1: kit files and the kit catalog
  '.github/workflows/izzy-ds-android.yml', // Plan 6 Task 11 step 6: Android CI workflow
];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A KIT_CREATE_GLOBS entry as an exact-case matcher for one packageDir.
function kitCreateMatcher(glob: string, packageDir: string): RegExp {
  const placeholder = '{packageDir}/';
  const prefix = glob.startsWith(placeholder) ? (packageDir === '.' ? '' : `${packageDir}/`) : '';
  const segments = (glob.startsWith(placeholder) ? glob.slice(placeholder.length) : glob).split('/');
  const body = segments
    .map((seg, i) => {
      const last = i === segments.length - 1;
      if (seg === '**') return last ? '.*' : '(?:[^/]+/)*';
      return seg.split('*').map(escapeRegExp).join('[^/]*') + (last ? '' : '/');
    })
    .join('');
  return new RegExp(`^${escapeRegExp(prefix)}${body}$`);
}
const GENERATED: readonly string[] = [`${OUTPUT_DIR}/**`, 'specs/index.md', `${HOME_DIR}/**`];
const HOME_ARTIFACT = `${HOME_DIR}/${OUTPUT_DIR}/artifact.json`; // Task 8's artifact as mirrored: never deleted
const CODEOWNERS_HOSTS: readonly string[] = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']; // GitHub's three locations (Task 7)

// Project files a manifest entry can never turn into kit files, whatever it lists (letter case ignored).
const PROTECTED = new Set(
  [CONFIG_PATH, '.izzy-ds/baseline.json' /* Plan 2's BASELINE_PATH */, '.izzy-ds/codeowners', ...CODEOWNERS_HOSTS, ROOT.product, ...HOOK_HOSTS, 'AGENTS.md', 'CLAUDE.md', '.gitignore'].map(fold),
);
function isProtectedProjectPath(p: string): boolean {
  const f = fold(p);
  if (PROTECTED.has(f) || f.startsWith('tokens/') || f.startsWith('specs/')) return true;
  // dependency manifests, wherever they sit
  return f === 'package.json' || f.endsWith('/package.json') || f === 'gradle/libs.versions.toml' || f.endsWith('/gradle/libs.versions.toml');
}

/**
 * Agent configuration and the other protected paths as they sit on disk (round 5, F1; round 6, R5-5): every watched
 * folder or file (isWatchedPath: agent configuration by name at any depth, `AGENTS.md` anywhere, and the protected
 * roots such as `.github`, `.vscode` and `Jenkinsfile`) and every symlink inside a watched folder, each with the repo
 * path its real path resolves to ('' for the root). A path that is one of those real paths, or lies under one, is that
 * watched path whatever it is called: with `.claude -> tools/claude`, `tools/claude/settings.json` is the hook host.
 */
export type AgentLinks = readonly { readonly path: string; readonly real: string }[];

// Past these, links multiply (`dK/.claude -> ..` in every folder) or a link reaches a huge tree: planning stops with a
// named error (round 6, R5-3; round 7, M-2).
const MAX_AGENT_LINKS = 10_000;
const MAX_ENTRIES_READ = 200_000;

/**
 * Reads AgentLinks for `root` (`budget.packageDir`: config.packageDir, for the protected project folders under it). The
 * search for watched paths (isWatchedPath) skips `.git` and `node_modules` folders and doesn't follow
 * symlinked folders outside watched paths (their targets inside the repo are searched where they are). Below a watched
 * path every link is followed, into `.git` and `node_modules` too (round 7, I-1: steps there are still `state`; this is
 * discovery). Each real folder's links are listed once and reused under every alias that reaches it, unless a loop cut
 * its walk short (round 7, M-2). A link that leaves the repo, dangles or loops names nothing a step can reach, and a
 * folder the user can't read is one no agent of theirs reads, so both are skipped. Past `budget.links` links (10,000)
 * or `budget.entries` directory entries read below watched paths (200,000) it throws PlanError('invalid').
 * finalizePlan and assertPlanAllowed read it once per call.
 */
export async function readAgentLinks(root: string, budget: { links?: number; entries?: number; packageDir?: string } = {}): Promise<AgentLinks> {
  const maxLinks = budget.links ?? MAX_AGENT_LINKS;
  const maxEntries = budget.entries ?? MAX_ENTRIES_READ;
  const packageDir = budget.packageDir ?? '.';
  const realRoot = await realpath(root);
  const links: { path: string; real: string }[] = [];
  // real folder -> the links below it (relative), for walks no loop cut short
  const memo = new Map<string, { rel: string; real: string }[]>();
  let entriesRead = 0;
  const inRepo = (abs: string): string | null => {
    const rel = path.relative(realRoot, abs);
    if (rel === '') return '';
    return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
  };
  const list = async (dir: string) => {
    try {
      return await readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(codeOf(e))) return [];
      throw e;
    }
  };
  const resolved = async (abs: string): Promise<{ abs: string; rel: string } | null> => {
    try {
      const real = await realpath(abs);
      const rel = inRepo(real);
      return rel === null ? null : { abs: real, rel };
    } catch (e) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(codeOf(e))) return null;
      throw e;
    }
  };
  const isDir = async (abs: string) => {
    try {
      return (await stat(abs)).isDirectory();
    } catch {
      return false;
    }
  };
  const tooMany = (top: string, what: string) => new PlanError('invalid', `too many agent-config links (> ${what}); remove the symlink loops under ${top}`);
  // The links below real folder `dir` (paths relative to it), for the watched path `top`. `walking` holds the folders
  // this walk is inside, so a loop back to one stops there (and leaves the result unmemoised).
  async function below(dir: string, top: string, walking: Set<string>): Promise<{ links: { rel: string; real: string }[]; complete: boolean }> {
    const known = memo.get(dir);
    if (known) return { links: known, complete: true };
    if (walking.has(dir)) return { links: [], complete: false };
    walking.add(dir);
    const entries = await list(dir);
    entriesRead += entries.length;
    if (entriesRead > maxEntries) throw tooMany(top, `${maxEntries} directory entries read`);
    const out: { rel: string; real: string }[] = [];
    let complete = true;
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let inner: string | null = null;
      if (entry.isSymbolicLink()) {
        const target = await resolved(abs);
        if (target === null) continue;
        out.push({ rel: entry.name, real: target.rel });
        if (await isDir(target.abs)) inner = target.abs;
      } else if (entry.isDirectory()) {
        inner = abs;
      }
      if (inner !== null) {
        const sub = await below(inner, top, walking);
        complete &&= sub.complete;
        for (const l of sub.links) out.push({ rel: `${entry.name}/${l.rel}`, real: l.real });
      }
      if (out.length > maxLinks) throw tooMany(top, String(maxLinks));
    }
    walking.delete(dir);
    if (complete) memo.set(dir, out);
    return { links: out, complete };
  }
  const record = (p: string, real: string) => {
    links.push({ path: p, real });
    if (links.length > maxLinks) throw tooMany(p, String(maxLinks));
  };
  async function watched(p: string, target: { abs: string; rel: string }): Promise<void> {
    record(p, target.rel);
    if (!(await isDir(target.abs))) return;
    for (const l of (await below(target.abs, p, new Set())).links) {
      links.push({ path: `${p}/${l.rel}`, real: l.real });
      if (links.length > maxLinks) throw tooMany(p, String(maxLinks));
    }
  }
  async function search(rel: string, dir: string): Promise<void> {
    for (const entry of await list(dir)) {
      if (['.git', 'node_modules'].includes(fold(entry.name))) continue;
      const p = rel === '' ? entry.name : `${rel}/${entry.name}`;
      const abs = path.join(dir, entry.name);
      if (isWatchedPath(p, packageDir)) {
        // a link is recorded; a real folder is recorded and searched for links below it; a real file names only itself
        if (entry.isSymbolicLink()) {
          const target = await resolved(abs);
          if (target !== null) await watched(p, target);
        } else if (entry.isDirectory()) {
          await watched(p, { abs, rel: p });
        }
      } else if (rel === '' && fold(entry.name) === 'docs' && entry.isSymbolicLink()) {
        // docs -> elsewhere: elsewhere/CODEOWNERS is GitHub's docs/CODEOWNERS
        const target = await resolved(abs);
        if (target !== null) record(p, target.rel);
      } else if (entry.isDirectory()) {
        await search(p, abs);
      }
    }
  }
  await search('', realRoot);
  return links;
}

// The paths `p` also is through AgentLinks: a link's path plus what follows its real path in `p` (folded segments).
// One that differs from `p` only by fold is `p` as the disk spells it (`.Claude` for `.claude`), the same file (as B1
// rules for the real-path check), so it isn't another name: its exact case would only miss the kit's skill folders.
function linkedPaths(p: string, links: AgentLinks): string[] {
  const segments = p.split('/');
  const out: string[] = [];
  for (const link of links) {
    const real = link.real === '' ? [] : link.real.split('/');
    if (real.length > segments.length || !real.every((s, i) => fold(s) === fold(segments[i]!))) continue;
    const linked = [link.path, ...segments.slice(real.length)].join('/');
    if (fold(linked) !== fold(p)) out.push(linked);
  }
  return out;
}

/** `paths` and what they are through AgentLinks. */
function linkedNames(paths: readonly string[], links: AgentLinks): string[] {
  const names = new Set<string>();
  for (const p of paths) for (const n of [p, ...linkedPaths(p, links)]) names.add(n);
  return [...names];
}

/** The agent configuration paths among `paths` and what they are through AgentLinks. */
function agentNames(paths: readonly string[], links: AgentLinks): string[] {
  return linkedNames(paths, links).filter(isAgentConfigPath);
}

// What checkStep needs beyond the Ownership interface: the AgentLinks and the manifest it was built with.
interface OwnershipContext {
  links: AgentLinks;
  manifest: KitManifest;
  isKitCreatePath: (p: string) => boolean;
}
const CONTEXT = new WeakMap<Ownership, OwnershipContext>();
const NO_CONTEXT: OwnershipContext = { links: [], manifest: { version: 1, kit: '', files: {}, blocks: {} }, isKitCreatePath: () => false };

// Classes in order: state, the role's root files, generated, KIT_CREATE_GLOBS, the manifest's kit files, project.
// Letter case is ignored only where a match tightens (state, build-only, the role files, generated); the kit class
// grants update and remove their writes, so it needs an exact-case match. Neither KIT_CREATE_GLOBS nor a manifest entry
// overrides the generated class. A manifest entry counts only when its key (the spelled path) is in KIT_CREATE_GLOBS,
// and never when the path, its key or any name either has through a link is a protected project file, agent
// configuration outside the kit's skill folders, or a protectedKind file outside KIT_CREATE_GLOBS (round 7).
function makeOwnership(config: Config | null, manifest: KitManifest, registryPaths: readonly string[], links: AgentLinks): Ownership {
  const role = config?.role ?? 'both';
  const roleFiles = new Set((role === 'consumer' ? consumerCopyPaths(config?.packageDir ?? '.') : BUILD_ONLY).map(fold));
  const roleClass: PathClass = role === 'consumer' ? 'generated' : 'build-only';
  const generatedFiles = new Set(registryPaths.map(fold));
  const generatedGlobs = [...GENERATED, ...Object.values(config?.platforms ?? {}).flatMap((pc) => pc?.generated ?? [])];
  const kitMatchers = KIT_CREATE_GLOBS.map((g) => kitCreateMatcher(g, config?.packageDir ?? '.'));
  const isKitCreatePath = (p: string): boolean => kitMatchers.some((re) => re.test(p));
  // A name is shielded when it is a protected file that isn't one of the kit's own creates; a path is shielded when it,
  // or any name it has through a link, is (round 8, R7-2: `AGENTS.md -> .izzy-ds/android/AGENTS.md` makes the target an
  // agent file, not kit).
  const shieldedName = (n: string): boolean =>
    !isKitCreatePath(n) && (isProtectedProjectPath(n) || (isAgentConfigPath(n) && !inKitSkillDir(n)) || protectedKind(n) !== null);
  const shielded = (p: string): boolean => linkedNames([p], links).some(shieldedName);
  const own: Ownership = {
    role,
    packageDir: config?.packageDir ?? '.',
    classify(p: string, manifestKey: string = p): PathClass {
      if (!isRepoPath(p)) throw new UnsafePathError(p, `${JSON.stringify(p)} is not a repo-relative POSIX path`);
      if (isStatePath(p)) return 'state';
      if (roleFiles.has(fold(p))) return roleClass;
      if (generatedFiles.has(fold(p)) || generatedGlobs.some((g) => inClassGlob(p, g, true))) return 'generated';
      if (isKitCreatePath(p) && !shielded(p)) return 'kit';
      if (Object.hasOwn(manifest.files, manifestKey) && isKitCreatePath(manifestKey) && !shielded(p) && !shielded(manifestKey)) return 'kit';
      return 'project';
    },
  };
  CONTEXT.set(own, { links, manifest, isKitCreatePath });
  return own;
}


// The config file's text, or null when there is none.
async function configTextOnDisk(root: string): Promise<string | null> {
  try {
    return await readTextSafe(root, CONFIG_PATH);
  } catch (e) {
    if (isMissing(e)) return null;
    if (isDirectoryRead(e)) throw new ConfigError('(file)', `${CONFIG_PATH} is a directory, not a file`);
    throw e;
  }
}

// config.packageDir from a config text, or '.' when there is none or it doesn't parse (readAgentLinks' packageDir).
function packageDirOf(text: string | null): string {
  if (text === null || text === '') return '.';
  try {
    return parseConfig(text).packageDir;
  } catch {
    return '.';
  }
}

function isHomeConfig(text: string | null): boolean {
  if (text === null) return false;
  try {
    return parseConfig(text).role !== 'consumer';
  } catch {
    return false;
  }
}

// The registry's generated paths. A tokens-dist/registry.json that isn't a valid registry throws RegistryError only when the
// config on disk already makes this a home or both repo (`izzy-ds build` rewrites it). When only a planned config does,
// the file isn't izzy-ds's: it is ignored here, and finalizePlan reports it as a conflict.
async function registryGenerated(root: string, homeOnDisk: boolean): Promise<string[]> {
  try {
    const registry = await loadRegistry(root);
    return [...registry.generated.web, ...registry.generated.ios, ...registry.generated.android];
  } catch (e) {
    if (isMissing(e)) return [];
    if (isDirectoryRead(e)) throw directoryInTheWay(REGISTRY_PATH);
    if (e instanceof RegistryError && !homeOnDisk) return [];
    throw e;
  }
}

/**
 * The ownership of `root`'s paths, from its config, `.izzy-ds/manifest.json` and, for a home or both config only,
 * `tokens-dist/registry.json` (a foreign one in a new project is never read). `configText` is the virtual config when a plan
 * creates or changes it ('' when the plan removes it); otherwise the config on disk is read. With no config at all
 * the role is `both`. `agentLinks` is readAgentLinks(root), read here when not given. A config that doesn't parse
 * throws ConfigError, and a broken registry in a repo whose config on disk is home or both throws RegistryError.
 */
export async function loadOwnership(root: string, configText?: string, agentLinks?: AgentLinks): Promise<Ownership> {
  const disk = await configTextOnDisk(root);
  const text = configText === undefined ? disk : configText;
  const config = text === null || text === '' ? null : parseConfig(text);
  const registry = config !== null && config.role !== 'consumer' ? await registryGenerated(root, isHomeConfig(disk)) : [];
  return makeOwnership(config, await loadManifest(root), registry, agentLinks ?? (await readAgentLinks(root)));
}

// The config text a step leaves, given the text before it (null = no config).
function configAfter(step: ApplyStep, config: string | null): string | null {
  switch (step.kind) {
    case 'create':
      return step.path === CONFIG_PATH ? step.contents : config;
    case 'integrate':
      return step.path === CONFIG_PATH ? (step.after === '' ? null : step.after) : config;
    case 'delete':
      return step.path === CONFIG_PATH ? null : config;
    case 'set-platform-config':
      return config === null ? null : mergePlatformPatch(config, step.platform, step.patch);
    default:
      return config;
  }
}

// `p` with its directory resolved through symlinks (inside the repo; one pointing outside throws UnsafePathError).
// The leaf is left as spelled: a symlinked target is finalizePlan's conflict, and writeFileSafe refuses it.
export async function realRepoPath(root: string, p: string): Promise<string> {
  const slash = p.lastIndexOf('/');
  if (slash === -1) return p;
  const realRoot = await resolveInside(root, '.');
  const dir = await resolveInside(root, p.slice(0, slash));
  return dir === realRoot ? p.slice(slash + 1) : `${toRepoPath(realRoot, dir)}/${p.slice(slash + 1)}`;
}

// True when a directory on `p`'s path (not its leaf) is a symlink. `realRoot`: the root's real path, for a caller that asks
// for many paths and resolved it once.
export async function symlinkOnPath(root: string, p: string, realRoot?: string): Promise<boolean> {
  let dir = realRoot ?? (await resolveInside(root, '.'));
  for (const segment of p.split('/').slice(0, -1)) {
    dir = path.join(dir, segment);
    try {
      if ((await lstat(dir)).isSymbolicLink()) return true;
    } catch (e) {
      if (isMissing(e)) return false;
      throw e;
    }
  }
  return false;
}

/** The first link on `p`'s folder path that can't be resolved (its target is missing, or it is part of a loop), or null. */
export async function unresolvedLink(root: string, p: string): Promise<string | null> {
  const realRoot = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  for (let i = 1; i <= segments.length; i++) {
    const abs = path.join(realRoot, ...segments.slice(0, i));
    const st = await lstat(abs).catch(() => null);
    if (st === null) return null;
    if (!st.isSymbolicLink()) continue;
    const leads = await realpath(abs).then(
      () => true,
      (e: unknown) => !isMissing(e) && codeOf(e) !== 'ELOOP',
    );
    if (!leads) return segments.slice(0, i).join('/');
  }
  return null;
}

export const KIT_THROUGH_LINK_WHY = 'a symlinked folder leads this kit file elsewhere; izzy-ds writes kit files only where no link redirects them';

// The documented agent-folder links (round 8, R7-1): `.claude`, `.agents` or `.cursor` at the root, strictly above the
// skill folder (`.claude -> tools/claude`).
export const AGENT_FOLDER_LINKS: ReadonlySet<string> = new Set(['.claude', '.agents', '.cursor']);

/**
 * True when no directory on `p`'s path is a symlink, except a documented agent-folder link as its first segment (round
 * 8, R7-1). Only then is `p` kit by its spelled name: with `.izzy-ds/android -> ../src` or `.claude/skills/izzy-ds/x ->
 * ../../../src`, a manifest key spelled through the link would make a team file kit. The leaf isn't looked at: a
 * symlinked target is finalizePlan's conflict, and writeFileSafe and removeFileSafe refuse it.
 */
export async function kitPathTrusted(root: string, p: string): Promise<boolean> {
  let dir = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  for (const [i, segment] of segments.entries()) {
    dir = path.join(dir, segment);
    try {
      if ((await lstat(dir)).isSymbolicLink() && !(i === 0 && AGENT_FOLDER_LINKS.has(fold(segment)))) return false;
    } catch (e) {
      if (isMissing(e)) return true;
      throw e;
    }
  }
  return true;
}

// The step's real path must permit it as well as its spelled path, so a symlinked directory can't reach .git,
// node_modules or any other class the spelling hides. The class comes from the real path; journal and manifest
// entries are still matched by the spelled path, the one init wrote through. A real path that is the spelled one on a
// folding volume (an NFD-stored folder, another letter case) with no symlink on the way is the same file: no re-check.
// A manifest entry is matched by the spelled path only when kitPathTrusted holds for it (round 8, R7-1).
async function assertRealPathAllowed(
  root: string,
  command: LifecycleCommand,
  step: Exclude<ApplyStep, { kind: 'run' }>,
  own: Ownership,
  journal: Journal,
  spelled: string,
  real: string,
  current: string | undefined,
): Promise<void> {
  if (real === spelled) return;
  const linked = await symlinkOnPath(root, spelled);
  if (!linked && fold(real) === fold(spelled)) return;
  const why = `${spelled} resolves to ${real}${linked ? ' through a symlinked directory' : ' on disk'}`;
  if (step.kind === 'set-platform-config') {
    const cls = own.classify(real);
    if (cls === 'project') return;
    const rule = cls === 'state' || cls === 'build-only' ? cls : 'set-platform-config';
    throw new OwnershipError(CONFIG_PATH, command, rule, `${command} may not set-platform-config ${escapeControls(CONFIG_PATH)}: ${escapeControls(why)}, a ${cls} path (rule ${rule})`);
  }
  try {
    const manifestKey = (await kitPathTrusted(root, spelled)) ? spelled : real;
    checkStep(command, { ...step, path: real }, own, journal, spelled, current, manifestKey);
  } catch (e) {
    if (!(e instanceof OwnershipError)) throw e;
    throw new OwnershipError(spelled, command, e.rule, `${e.message}; ${escapeControls(why)}`);
  }
}

// The UTF-8 text of `p` on disk when its sha256 is `digest`; otherwise undefined.
async function textWithDigest(root: string, p: string, digest: string): Promise<string | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(root, p);
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
  if (sha256(bytes) !== digest) return undefined;
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
}

// The UTF-8 text of `p` on disk, null when it is absent, undefined when it isn't UTF-8 text.
async function textOnDisk(root: string, p: string): Promise<string | null | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(root, p);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
}

// The text a step leaves at its path, given the text before it: null for none, undefined when the walk can't tell.
// A managed block is applied with upsertBlock, so a remove that empties a block and then deletes the host it emptied
// can be checked against what the block step leaves.
function textAfter(step: ApplyStep, before: string | null | undefined): string | null | undefined {
  if (step.kind === 'create') return step.contents;
  if (step.kind === 'integrate') return step.after === '' ? null : step.after;
  if (step.kind === 'delete') return null;
  if (step.kind === 'record') return before; // no byte changes
  if (step.kind !== 'managed-block' || before === undefined) return undefined;
  try {
    return upsertBlock(before ?? '', step.path, step.marker, step.block);
  } catch (e) {
    if (e instanceof BlockError) return undefined;
    throw e;
  }
}

/**
 * assertAllowed for each step in order, each classified with the config the steps before it leave (the disk's config
 * first), for its spelled path and for its real path through any symlinked directory. A `remove` delete of a hook
 * host is also checked against the content it deletes: the disk's, or what an earlier step of the plan leaves there.
 * Agent configuration is matched by real path too (readAgentLinks, read once here unless `agentLinks` is given).
 * finalizePlan checks its kept steps with it, and applyPlan (Task 3) must check a plan's steps with it too.
 */
export async function assertPlanAllowed(root: string, command: LifecycleCommand, steps: readonly ApplyStep[], journal: Journal, agentLinks?: AgentLinks): Promise<void> {
  let config = await configTextOnDisk(root);
  const links = agentLinks ?? (await readAgentLinks(root, { packageDir: packageDirOf(config) }));
  let own: Ownership | null = null;
  let ownConfig: string | null = null;
  // fold(real path) -> the text an earlier step leaves there. Folded, so two spellings of one file on a folding
  // volume share an entry (on a case-sensitive one a false match only refuses).
  const planned = new Map<string, string | null | undefined>();
  for (const step of steps) {
    if (own === null || config !== ownConfig) {
      own = await loadOwnership(root, config ?? '', links);
      ownConfig = config;
    }
    const spelled = step.kind === 'run' ? null : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path;
    // a path that isn't a project-edit path is refused by the spelled check before anything is resolved
    const real = spelled !== null && isProjectEditPath(spelled) ? await realRepoPath(root, spelled) : null;
    let current: string | undefined;
    if (command === 'remove' && step.kind === 'delete' && real !== null) {
      const key = fold(real);
      const earlier = planned.get(key);
      current = !planned.has(key) ? await textWithDigest(root, step.path, step.digest) : typeof earlier === 'string' && sha256(earlier) === step.digest ? earlier : undefined;
    }
    checkStep(command, step, own, journal, spelled ?? '', current);
    if (step.kind !== 'run' && spelled !== null && real !== null) await assertRealPathAllowed(root, command, step, own, journal, spelled, real, current);
    // A kit file is written or deleted only where no symlinked folder leads it elsewhere (round 9, M-3; Task 3 review
    // I-1). Checked here, so finalizePlan and every write applyPlan makes share the rule, and a link made after planning
    // (`.izzy-ds/android -> ../.github/workflows`) is refused at write time.
    // A `record` step takes the file for the kit's, so it asks the same (issue #207)
    if (step.kind === 'create' || step.kind === 'delete' || step.kind === 'record') {
      const kit = step.kind === 'create' ? step.owner === 'kit' : step.kind === 'record' || own.classify(step.path) === 'kit';
      if (kit && !(await kitPathTrusted(root, step.path))) refuse(command, step, 'kit-through-link', KIT_THROUGH_LINK_WHY);
    }
    config = configAfter(step, config);
    if (real !== null) {
      const key = fold(real);
      const before = step.kind !== 'managed-block' ? undefined : planned.has(key) ? planned.get(key) : await textOnDisk(root, step.path);
      planned.set(key, textAfter(step, before));
    }
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const getOwn = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
// A copy of `o` with key `k` set to `v` (or dropped, for undefined), key order kept. Defined, never assigned, so a
// parsed own "__proto__" key stays a plain key.
function withKey(o: Record<string, unknown>, k: string, v: unknown): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  const define = (key: string, value: unknown) => Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  for (const key of Object.keys(o)) {
    if (key !== k) define(key, o[key]);
    else if (v !== undefined) define(key, v);
  }
  if (!Object.hasOwn(o, k) && v !== undefined) define(k, v);
  return out;
}

// The two handlers Task 5 writes, exactly (its "two hook entries"), for packageDir prefix P ('' or '<packageDir>/'):
// - Claude Code (exec form): { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/<P>node_modules/izzy-ds/
//   dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'], timeout?, statusMessage? };
// - Codex: { type: 'command', command: 'F="$(git rev-parse --show-toplevel)/<P>node_modules/izzy-ds/dist/cli/index.js";
//   [ ! -f "$F" ] || node "$F" hook --agent codex', commandWindows: 'node <P>node_modules/izzy-ds/dist/cli/index.js hook
//   --agent codex', timeout?, statusMessage? }.
// No other key: anything else (a group's `hooks`, `async`, `env`) is the team's.
const CLAUDE_HANDLER_KEYS = new Set(['type', 'command', 'args', 'timeout', 'statusMessage']);
const CODEX_HANDLER_KEYS = new Set(['type', 'command', 'commandWindows', 'timeout', 'statusMessage']);
const CLAUDE_ARGS_TAIL = ['hook', '--agent', 'claude-code', '--source', 'project'];
const PROJECT_DIR = '${CLAUDE_PROJECT_DIR}/';
const isPackagePrefix = (p: string): boolean => p === '' || (p.endsWith('/') && isRepoPath(p.slice(0, -1)) && !/["$`\\\s;&|<>']/.test(p));

// Which of Task 5's two handlers `entry` is, exactly, with its packageDir prefix; null for anything else.
function kitHandlerShape(entry: unknown): { kind: 'claude' | 'codex'; prefix: string } | null {
  if (!isObject(entry) || getOwn(entry, 'type') !== 'command') return null;
  const keys = Object.keys(entry);
  const command = getOwn(entry, 'command');
  if (command === 'node') {
    const args = getOwn(entry, 'args');
    if (!keys.every((k) => CLAUDE_HANDLER_KEYS.has(k)) || !Array.isArray(args) || args.length !== CLAUDE_ARGS_TAIL.length + 1) return null;
    const first = args[0];
    if (typeof first !== 'string' || !first.startsWith(PROJECT_DIR) || !first.endsWith(IZZY_HOOK_MARKER) || first.length < PROJECT_DIR.length + IZZY_HOOK_MARKER.length) return null;
    const prefix = first.slice(PROJECT_DIR.length, first.length - IZZY_HOOK_MARKER.length);
    return isPackagePrefix(prefix) && CLAUDE_ARGS_TAIL.every((a, i) => args[i + 1] === a) ? { kind: 'claude', prefix } : null;
  }
  const windows = getOwn(entry, 'commandWindows');
  if (!keys.every((k) => CODEX_HANDLER_KEYS.has(k)) || typeof command !== 'string' || typeof windows !== 'string') return null;
  const tail = `${IZZY_HOOK_MARKER} hook --agent codex`;
  const prefix = windows.startsWith('node ') && windows.endsWith(tail) ? windows.slice('node '.length, windows.length - tail.length) : null;
  if (prefix === null || !isPackagePrefix(prefix)) return null;
  return command === `F="$(git rev-parse --show-toplevel)/${prefix}${IZZY_HOOK_MARKER}"; [ ! -f "$F" ] || node "$F" hook --agent codex` ? { kind: 'codex', prefix } : null;
}

/**
 * True for a hook handler in exactly the shape Task 5 writes (the Claude Code exec-form entry or the Codex entry, for
 * any packageDir): what json-hook-strip removes. A handler that only mentions IZZY_HOOK_MARKER is the team's.
 */
export function isKitHookHandler(entry: unknown): boolean {
  return kitHandlerShape(entry) !== null;
}

// Task 5's matcher per hook host, and which handler goes there.
const KIT_HOOK_PLACE: Record<string, { kind: 'claude' | 'codex'; matcher: string }> = {
  '.claude/settings.json': { kind: 'claude', matcher: 'Edit|Write' },
  '.codex/hooks.json': { kind: 'codex', matcher: 'apply_patch|Edit|Write' },
};

// Every kit handler in a hook file, with its event, its group's matcher, and whether that group is the kit's own (no
// key besides `matcher` and `hooks`, nothing but kit handlers). A bare handler in an event list has no group.
function kitHandlerPlaces(doc: unknown): { event: string; matcher: unknown; handler: unknown; kitGroup: boolean }[] {
  const hooks = isObject(doc) ? getOwn(doc, 'hooks') : undefined;
  if (!isObject(hooks)) return [];
  const out: { event: string; matcher: unknown; handler: unknown; kitGroup: boolean }[] = [];
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (isKitHookHandler(g)) out.push({ event, matcher: undefined, handler: g, kitGroup: false });
      const handlers = isObject(g) ? getOwn(g, 'hooks') : undefined;
      if (!isObject(g) || !Array.isArray(handlers)) continue;
      const kitGroup = Object.keys(g).every(isKitGroupKey) && handlers.length > 0 && handlers.every(isKitHookHandler);
      for (const h of handlers) if (isKitHookHandler(h)) out.push({ event, matcher: getOwn(g, 'matcher'), handler: h, kitGroup });
    }
  }
  return out;
}

// An update's new kit handlers sit where Task 5 puts them (round 7, M-3): in `hooks.PostToolUse`, in a group of their
// own with the host's exact matcher, the host's handler kind, and the configured packageDir's prefix.
function addedHandlersFit(host: string, before: unknown, after: unknown, packageDir: string): boolean {
  const place = KIT_HOOK_PLACE[host];
  if (place === undefined) return false;
  const prefix = packageDir === '.' ? '' : `${packageDir}/`;
  const key = (p: { event: string; matcher: unknown; handler: unknown }) => prettyJson([p.event, p.matcher ?? null, p.handler]);
  const had = new Set(kitHandlerPlaces(before).map(key));
  return kitHandlerPlaces(after).every((p) => {
    if (had.has(key(p))) return true;
    const shape = kitHandlerShape(p.handler)!;
    return p.kitGroup && p.event === 'PostToolUse' && p.matcher === place.matcher && shape.kind === place.kind && shape.prefix === prefix;
  });
}

// A matcher group izzy-ds wrote: no keys besides `matcher` and `hooks`.
const isKitGroupKey = (key: string): boolean => key === 'matcher' || key === 'hooks';

type Pointers = readonly (readonly string[])[];
type ObjectSpanOf = Extract<JsonSpan, { kind: 'object' }>;
// True when `pointer` is one of `created` (json-unset's list; unlike json-hook-strip's, an absent list names none).
const isCreated = (created: Pointers, pointer: readonly string[]): boolean =>
  created.some((c) => c.length === pointer.length && c.every((s, i) => s === pointer[i]));
// True when `pointer` is one of the containers the merge created; every container counts when `created` is absent.
const madeByKit = (created: Pointers | undefined, pointer: readonly string[]): boolean =>
  created === undefined || created.some((c) => c.length === pointer.length && c.every((s, i) => s === pointer[i]));

// The hook file (Claude Code's and Codex's shape, `{ hooks: { <event>: [{ matcher?, hooks: [handler] }] } }`) without
// the handlers isKitHookHandler matches, without a matcher group that held only those (and no keys besides `matcher`
// and `hooks`), and without the event lists and `hooks` object it empties when `created` lists them (all of them when
// `created` is absent). Anything else is kept.
function stripIzzyHooks(doc: unknown, created?: Pointers): { value: unknown; changed: boolean } {
  const hooks = isObject(doc) ? getOwn(doc, 'hooks') : undefined;
  if (!isObject(doc) || !isObject(hooks)) return { value: doc, changed: false };
  let changed = false;
  // filled in place (Codex review A1-8: a copy per event was quadratic), each key defined, never assigned, so a parsed
  // own "__proto__" stays a plain key of this null-prototype object
  const events = Object.create(null) as Record<string, unknown>;
  const keep = (event: string, value: unknown) => Object.defineProperty(events, event, { value, enumerable: true, writable: true, configurable: true });
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) {
      keep(event, groups);
      continue;
    }
    const kept: unknown[] = [];
    for (const g of groups) {
      if (isKitHookHandler(g)) continue; // a bare handler in the event list
      const handlers = isObject(g) ? getOwn(g, 'hooks') : undefined;
      if (!isObject(g) || !Array.isArray(handlers)) {
        kept.push(g);
        continue;
      }
      const rest = handlers.filter((h) => !isKitHookHandler(h));
      if (rest.length === handlers.length) kept.push(g);
      else if (rest.length > 0 || !Object.keys(g).every(isKitGroupKey)) kept.push(withKey(g, 'hooks', rest));
    }
    if (kept.length !== groups.length || kept.some((g, i) => g !== groups[i])) changed = true;
    if (kept.length > 0 || groups.length === 0 || !madeByKit(created, ['hooks', event])) keep(event, kept);
  }
  if (!changed) return { value: doc, changed: false };
  return { value: withKey(doc, 'hooks', Object.keys(events).length > 0 || !madeByKit(created, ['hooks']) ? events : undefined), changed: true };
}

// Codex re-check 3, S2-7; re-check 4, T2-8: the one JSON reader of the ownership check, bounded by depth alone: a value
// nested deeper than MAX_JSON_DEPTH reads as no JSON at all, so nothing here ever serializes or walks it recursively
// (prettyJson, the reversals) and it gets the normal refusal. Key names are not its business: a team's `constructor` key
// is kept as any other, and every walk here asks own properties only (Object.hasOwn). The walk is iterative.
function parseJson(text: string): { value: unknown } | null {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  return withinDepth(value) ? { value } : null;
}
function withinDepth(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (depth >= MAX_JSON_DEPTH) return false;
    for (const child of Object.values(v)) stack.push([child, depth + 1]);
  }
  return true;
}

// A cut out of a JSON text: the `index`th member or element of `container`.
export interface Cut {
  container: JsonSpan;
  index: number;
}

// `text` without that member or element and the comma and whitespace between it and its neighbour; every other byte is
// kept. A child before others takes the gap up to the next one with it, the last of several the gap back to the one
// before. The only one takes the space inside the brackets (so `{ "a": 1 }` becomes `{}`), or with `keepInside` only the
// space before it, so a container the team had gets its own inside back (`[ ]` stays `[ ]` once the kit's
// `[\n  {…} ]` loses its group: Task 5 inserts right after the bracket).
export function cutChild(text: string, { container, index }: Cut, keepInside = false): string {
  const kids =
    container.kind === 'object'
      ? container.members.map((m) => ({ start: m.start, end: m.value.end }))
      : container.kind === 'array'
        ? container.items.map((v) => ({ start: v.start, end: v.end }))
        : [];
  if (kids.length === 1) return text.slice(0, container.start + 1) + text.slice(keepInside ? kids[0]!.end : container.end - 1);
  if (index < kids.length - 1) return text.slice(0, kids[index]!.start) + text.slice(kids[index + 1]!.start);
  return text.slice(0, kids[index - 1]!.end) + text.slice(kids[index]!.end);
}

const valueAt = (text: string, span: JsonSpan): unknown => JSON.parse(text.slice(span.start, span.end)) as unknown;

// The next cut json-hook-strip makes in `doc` (the text's spans), or null when no izzy-ds hook entry is left. The same
// choices stripIzzyHooks makes on the parsed value: a bare izzy-ds handler in an event list, a matcher group whose
// handlers are all izzy-ds's, or one izzy-ds handler among others; a group that empties its event list takes the
// event with it, and the last event takes `hooks`, each only when `created` lists it (always when it is absent).
function nextHookCut(text: string, doc: JsonSpan, created: Pointers | undefined): Cut | null {
  if (doc.kind !== 'object') return null;
  const at = doc.members.findIndex((m) => m.key === 'hooks');
  const hooks = at === -1 ? undefined : doc.members[at]!.value;
  if (hooks?.kind !== 'object') return null;
  for (const [e, event] of hooks.members.entries()) {
    const groups = event.value;
    if (groups.kind !== 'array') continue;
    for (const [g, group] of groups.items.entries()) {
      let cut: Cut | null = null;
      if (isKitHookHandler(valueAt(text, group))) cut = { container: groups, index: g };
      else if (group.kind === 'object') {
        const handlers = group.members.find((m) => m.key === 'hooks')?.value;
        if (handlers?.kind === 'array') {
          const izzy = handlers.items.map((h) => isKitHookHandler(valueAt(text, h)));
          if (izzy.length > 0 && izzy.every(Boolean) && group.members.every((m) => isKitGroupKey(m.key))) cut = { container: groups, index: g };
          else if (izzy.some(Boolean)) cut = { container: handlers, index: izzy.indexOf(true) };
        }
      }
      if (cut === null) continue;
      if (cut.container === groups && groups.items.length === 1 && madeByKit(created, ['hooks', event.key])) {
        cut = hooks.members.length === 1 && madeByKit(created, ['hooks']) ? { container: doc, index: at } : { container: hooks, index: e };
      }
      return cut;
    }
  }
  return null;
}

/**
 * `text` with a journal edit's reversal applied, or null when it no longer applies (Tasks 2 and 16):
 * - `json-unset` removes the key at `pointer` while it still deep-equals `value`, with each container in its `created`
 *   that leaves empty; with `created` present, a container the team had keeps its own inside (`{ }` stays `{ }`);
 * - `json-hook-strip` removes the handlers isKitHookHandler matches (the exact shapes Task 5 writes; a team handler that
 *   only mentions IZZY_HOOK_MARKER is kept as the team's), with the groups, event lists and `hooks`
 *   object that leaves empty. Its marker must be IZZY_HOOK_MARKER.
 * Both are surgical text edits: only the removed member or element goes, with the comma and whitespace that separate it,
 * and every other byte stays (indent, line endings, number spellings, member order). The result must read as the
 * document the reversal means and be a strict subtraction of `text`. A text that isn't JSON as written, has a
 * duplicate key or nests too deep gives null.
 */
export function applyReversal(text: string, r: Reversal): string | null {
  const read = readJsonSpans(text);
  if (!read.ok) return null; // not JSON, a duplicate key, or nested too deep
  const doc = JSON.parse(text) as unknown;
  let out = text;
  let expected: unknown;
  if (r.kind === 'json-hook-strip') {
    if (r.marker !== IZZY_HOOK_MARKER) return null;
    const { value, changed } = stripIzzyHooks(doc, r.created);
    if (!changed) return text;
    expected = value;
    // one cut at a time, each on a fresh read of the text: every cut removes at least one izzy-ds entry. With
    // `created`, a container left holding one child is one the team had, so it keeps its own inside.
    for (let cut = nextHookCut(out, read.tree, r.created); cut !== null; ) {
      out = cutChild(out, cut, r.created !== undefined);
      const again = readJsonSpans(out);
      if (!again.ok) return null;
      cut = nextHookCut(out, again.tree, r.created);
    }
  } else {
    if (r.pointer.length === 0) return null;
    // the containers on the way, parsed and as spans: parents[i] and nodes[i] hold pointer[i]
    const parents: Record<string, unknown>[] = [];
    const nodes: ObjectSpanOf[] = [];
    let parent: unknown = doc;
    let node: JsonSpan | undefined = read.tree;
    for (const seg of r.pointer) {
      if (!isObject(parent) || !Object.hasOwn(parent, seg) || node?.kind !== 'object') return null;
      parents.push(parent);
      nodes.push(node);
      parent = parent[seg];
      node = node.members.find((m) => m.key === seg)?.value;
    }
    const at = r.pointer.length - 1;
    if (prettyJson(parents[at]![r.pointer[at]!]) !== prettyJson(r.value)) return null;
    // the key, or the outermost container above it that the edit created and that holds nothing else
    let cut = at;
    while (cut > 0 && r.created !== undefined && isCreated(r.created, r.pointer.slice(0, cut)) && Object.keys(parents[cut]!).length === 1) cut--;
    delete parents[cut]![r.pointer[cut]!];
    expected = doc;
    const container = nodes[cut]!;
    out = cutChild(text, { container, index: container.members.findIndex((m) => m.key === r.pointer[cut]) }, r.created !== undefined);
  }
  const result = parseJson(out);
  return result !== null && prettyJson(result.value) === prettyJson(expected) && isStrictSubtraction(out, text) ? out : null;
}

// '' is an absent file, the same as an empty object.
function jsonOrEmpty(text: string): { value: unknown } | null {
  return text === '' ? { value: {} } : parseJson(text);
}

// Both sides hold a home pin with the same url, and only the pin's ref, commit and digest differ.
function differsOnlyInHome(before: string, after: string): boolean {
  const a = parseJson(before);
  const b = parseJson(after);
  if (!a || !b || !isObject(a.value) || !isObject(b.value)) return false;
  const ha = getOwn(a.value, 'home');
  const hb = getOwn(b.value, 'home');
  if (!isObject(ha) || !isObject(hb) || typeof getOwn(ha, 'url') !== 'string' || getOwn(ha, 'url') !== getOwn(hb, 'url')) return false;
  const pinRest = (h: Record<string, unknown>) => withKey(withKey(withKey(h, 'ref', undefined), 'commit', undefined), 'digest', undefined);
  return (
    prettyJson(withKey(a.value, 'home', undefined)) === prettyJson(withKey(b.value, 'home', undefined)) &&
    prettyJson(pinRest(ha)) === prettyJson(pinRest(hb))
  );
}

// The pointers of the hook containers (`hooks`, `hooks.<event>`) that `b` has and `a` doesn't: what a merge created.
function containersAdded(a: unknown, b: unknown): string[][] {
  const ha = isObject(a) ? getOwn(a, 'hooks') : undefined;
  const hb = isObject(b) ? getOwn(b, 'hooks') : undefined;
  if (!isObject(hb)) return [];
  const out: string[][] = isObject(ha) ? [] : [['hooks']];
  for (const event of Object.keys(hb)) if (!isObject(ha) || !Object.hasOwn(ha, event)) out.push(['hooks', event]);
  return out;
}

// The two sides differ only in izzy-ds hook entries: equal once those are stripped, either with every emptied
// container removed or with only the containers `after` adds removed (so a group merged into the team's own empty
// event list counts). Both strips only remove izzy-ds entries and containers they leave empty. The handlers `after`
// adds must also sit where Task 5 puts them, for this host and packageDir (addedHandlersFit).
function differsOnlyInIzzyHooks(host: string, before: string, after: string, packageDir: string): boolean {
  const a = jsonOrEmpty(before);
  const b = jsonOrEmpty(after);
  if (!a || !b) return false;
  const same = (created?: Pointers) => prettyJson(stripIzzyHooks(a.value, created).value) === prettyJson(stripIzzyHooks(b.value, created).value);
  return (same() || same(containersAdded(a.value, b.value))) && addedHandlersFit(host, a.value, b.value, packageDir);
}

export const JOURNAL_ADDS_CONTENT = 'journal edit would add content; remove it by hand';

function isSubsequence<T>(xs: readonly T[], ys: readonly T[], match: (x: T, y: T) => boolean): boolean {
  let j = 0;
  for (const x of xs) {
    while (j < ys.length && !match(x, ys[j]!)) j++;
    if (j === ys.length) return false;
    j++;
  }
  return true;
}

// Every member of `a` is in `b`, as written: object members in the same relative order (by key) with subset values,
// array elements as an ordered subsequence of subset elements, numbers spelled the same, other values equal.
function sourceSubset(a: JsonNode, b: JsonNode): boolean {
  switch (a.kind) {
    case 'object': {
      if (b.kind !== 'object') return false;
      let j = 0;
      for (const [key, value] of a.members) {
        while (j < b.members.length && b.members[j]![0] !== key) j++; // keys are unique on both sides
        if (j === b.members.length || !sourceSubset(value, b.members[j]![1])) return false;
        j++;
      }
      return true;
    }
    case 'array':
      return b.kind === 'array' && isSubsequence(a.items, b.items, sourceSubset);
    case 'number':
      return b.kind === 'number' && a.lexeme === b.lexeme;
    case 'string':
      return b.kind === 'string' && a.value === b.value;
    case 'literal':
      return b.kind === 'literal' && a.value === b.value;
  }
}

// True when a lenient reader takes `text` as JSON: after dropping a leading BOM, and comments and trailing commas
// outside strings (lenientJsonText). Valid JSON always is.
function readsAsJson(text: string): boolean {
  return parseJson(lenientJsonText(text)) !== null;
}

// JSON-like by shape (round 6, R5-2): readers such as TypeScript and jsonc-parser also take U+00A0, a mid-file U+FEFF,
// VT, FF, U+2028 and U+3000 as whitespace, which no normaliser can keep up with. So a `.json`, `.jsonc` or `.json5`
// path is JSON-like, and so is a text that opens with `{` after a BOM, Unicode whitespace and comments. `[` isn't in the
// rule, so `gradle/libs.versions.toml` (`[versions]`) still compares by lines.
const JSON_PATH = /\.(json|jsonc|json5)$/i;
const LEADING_SPACE = /^[\s\p{Zs}\uFEFF\u2028\u2029\v\f]+/u;
function opensLikeJson(text: string): boolean {
  let rest = text;
  for (;;) {
    rest = rest.replace(LEADING_SPACE, '');
    if (rest.startsWith('//')) {
      const eol = rest.search(/[\n\r\u2028\u2029]/);
      rest = eol === -1 ? '' : rest.slice(eol);
    } else if (rest.startsWith('/*')) {
      const close = rest.indexOf('*/', 2);
      rest = close === -1 ? '' : rest.slice(close + 2);
    } else {
      return rest.startsWith('{');
    }
  }
}

/**
 * True when going from `after` back to `before` only removes content. When both are JSON as written, every member of
 * `before` is in `after` as written there: in the same order at every depth, with each number spelled the same.
 * Otherwise lines are compared (every line of `before` in `after`, in order) only when neither side is JSON-like: not a
 * `.json`/`.jsonc`/`.json5` `path`, not a text that opens with `{` after a BOM, Unicode whitespace and comments, and
 * not JSON to a lenient reader (a leading BOM, comments and trailing commas dropped). Only one side JSON (whatever the
 * file's name), a duplicate key on either side, or nesting too deep is never one either: deleting lines there can move
 * JSON members. An empty `before` (the file was absent) always is. A reversal never adds content (Task 16 plans only
 * these, passing the file's path).
 */
export function isStrictSubtraction(before: string, after: string, path?: string): boolean {
  if (before === '') return true;
  const a = readJsonSource(before);
  const b = readJsonSource(after);
  if (a.ok && b.ok) return sourceSubset(a.tree, b.tree);
  // Lines only for the kinds the kit edits by lines (round 7, M-1); without a path the kind is unknown
  if (path === undefined || !isLineKind(path)) return false;
  if (JSON_PATH.test(path) || opensLikeJson(before) || opensLikeJson(after) || readsAsJson(before) || readsAsJson(after)) return false;
  return isSubsequence(before.split('\n'), after.split('\n'), (x, y) => x === y);
}

const HOOK_STRIP: Reversal = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER };
const HOOK_HOST_NAMES = new Set(HOOK_HOSTS.map(fold));
// Letter case is ignored: on a folding volume `.Claude/Settings.json` is the hook host, and these checks only refuse.
const isHookHost = (p: string): boolean => HOOK_HOST_NAMES.has(fold(p));

// True when stripping izzy-ds's hook entries from `text` leaves an empty JSON object.
function stripLeavesNothing(text: string): boolean {
  const stripped = applyReversal(text, HOOK_STRIP);
  const read = stripped === null ? null : readJsonSource(stripped);
  return read !== null && read.ok && read.tree.kind === 'object' && read.tree.members.length === 0;
}

/**
 * True when `p` is one of the HOOK_HOSTS (letter case ignored) and stripping izzy-ds's hook entries from `text`
 * leaves an empty JSON object: everything in it is izzy-ds's, so `remove` may delete it (finalizePlan).
 */
export function isIzzyOnlyHookHost(p: string, text: string): boolean {
  return isHookHost(p) && stripLeavesNothing(text);
}

// Whether `step` undoes a journal edit: 'ok', 'adds' when its only match is an exact inverse that would add content,
// or 'none'. `step.path` is the spelled path the journal names; `names` are every name the file has (spelled and
// real), each of which must keep the edit a strict subtraction (a `.json` real path makes it JSON-like).
function journalUndo(step: { path: string; before: string; after: string }, journal: Journal, names: readonly string[]): 'ok' | 'adds' | 'none' {
  // Codex re-check R2-11: a json-unset applies only while the key holds its recorded value, so the current value is read
  // once and only a reversal recorded with that value is tried; the rest can't apply and are never parsed against the text
  let now: { doc: unknown } | null | undefined;
  const holds = (r: Extract<Reversal, { kind: 'json-unset' }>): boolean => {
    if (now === undefined) {
      const parsed = parseJson(step.before);
      now = parsed === null ? null : { doc: parsed.value };
    }
    if (now === null) return false;
    let at: unknown = now.doc;
    for (const seg of r.pointer) {
      if (!isObject(at) || !Object.hasOwn(at, seg)) return false;
      at = at[seg];
    }
    return prettyJson(at) === prettyJson(r.value);
  };
  let adds = false;
  // Codex review A2-13: a key the kit set again later (init's pin, then update's) is undone by one json-unset of the
  // value it holds now, with the containers any of those edits created (`created` united): init made devDependencies,
  // the later pin found it there and recorded none. Each group is appended to in place and its `created` united once,
  // by key (R2-11: copying the group for every edit was quadratic in the number of pins).
  // Each reversal recorded with the current value is tried as recorded too, once per distinct `created` (a subset of the
  // pointer's prefixes, so a handful at most).
  const unsets = new Map<string, { count: number; created: Map<string, string[]>; match: Extract<Reversal, { kind: 'json-unset' }> | null; tried: Set<string> }>();
  for (const entry of journal.entries) {
    for (const edit of entry.edits) {
      if (edit.path !== step.path) continue;
      if (step.before === edit.after && step.after === edit.before) {
        if (names.every((n) => isStrictSubtraction(edit.before, edit.after, n))) return 'ok';
        adds = true;
      }
      const r = edit.reverse;
      if (r === undefined) continue;
      if (r.kind !== 'json-unset') {
        if (applyReversal(step.before, r) === step.after) return 'ok';
        continue;
      }
      const key = JSON.stringify(r.pointer);
      let group = unsets.get(key);
      if (group === undefined) unsets.set(key, (group = { count: 0, created: new Map(), match: null, tried: new Set() }));
      group.count++;
      for (const c of r.created ?? []) group.created.set(JSON.stringify(c), c);
      const as = JSON.stringify(r.created ?? null);
      if (group.tried.has(as) || !holds(r)) continue;
      group.tried.add(as);
      group.match = r;
      if (applyReversal(step.before, r) === step.after) return 'ok';
    }
  }
  for (const group of unsets.values()) {
    if (group.count < 2 || group.match === null) continue;
    const r = group.match;
    if (applyReversal(step.before, { kind: 'json-unset', pointer: r.pointer, value: r.value, created: [...group.created.values()] }) === step.after) return 'ok';
  }
  return adds ? 'adds' : 'none';
}

// [rule, why] when `command` may not make this integration edit in a project file, else null.
function integrateRefusal(
  command: LifecycleCommand,
  step: { path: string; before: string; after: string },
  own: Ownership,
  journal: Journal,
  spelled: string,
): [string, string] | null {
  switch (command) {
    case 'init':
    case 'adopt':
      return null;
    case 'sync':
      return step.path === CONFIG_PATH && differsOnlyInHome(step.before, step.after)
        ? null
        : ['sync-home-only', `sync changes only the home pin's ref, commit and digest in ${CONFIG_PATH}`];
    case 'update': {
      // by the spelled name (fix 2b): a manifest or hook host reached through a symlinked folder keeps its allowance
      const pkg = own.packageDir === '.' ? 'package.json' : `${own.packageDir}/package.json`;
      if (spelled === pkg || DEPENDENCY_MANIFESTS.slice(1).includes(spelled)) return null;
      if (HOOK_HOSTS.includes(spelled) && differsOnlyInIzzyHooks(spelled, step.before, step.after, own.packageDir)) return null;
      return ['update-integrate', `update edits only ${pkg}, gradle/libs.versions.toml and the izzy-ds entries in ${HOOK_HOSTS.join(' and ')}`];
    }
    case 'migrate':
      return SCHEMA_BEARING.some((g) => inClassGlob(step.path, g, false))
        ? null
        : ['migrate-schema', `migrate edits only schema-bearing files (${SCHEMA_BEARING.join(', ')})`];
    case 'remove': {
      const undo = journalUndo({ ...step, path: spelled }, journal, [spelled, step.path]); // the journal names the path init wrote through
      if (undo === 'ok') return null;
      if (undo === 'adds') return ['remove-adds-content', JOURNAL_ADDS_CONTENT];
      return ['remove-journal', "remove only undoes a journaled edit: its exact inverse, or its reversal applied to the file's content"];
    }
  }
}

function refuse(command: LifecycleCommand, step: ApplyStep, rule: string, why: string): never {
  const target = step.kind === 'run' ? step.command.join(' ') : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path;
  const shown = step.kind === 'run' || isRepoPath(target) ? escapeControls(target) : JSON.stringify(target);
  throw new OwnershipError(step.kind === 'run' ? '' : target, command, rule, `${command} may not ${step.kind} ${shown}: ${why} (rule ${rule})`);
}

/**
 * Throws OwnershipError unless `command` may make `step` (spec §9.3's mutation table). The error names the command,
 * the step kind, the path and the rule. A `remove` delete of a hook host also needs the content it deletes, which
 * only assertPlanAllowed reads, so assertAllowed alone refuses it (rule `remove-hook-host`).
 */
export function assertAllowed(command: LifecycleCommand, step: ApplyStep, own: Ownership, journal: Journal): void {
  checkStep(command, step, own, journal, step.kind === 'run' ? '' : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path, undefined);
}

const STRIP_ONLY = "remove changes a hook host only by stripping izzy-ds's own hook entries (json-hook-strip)";
const KIT_SKILL_ONLY = "remove changes izzy-ds's own skill folders only by deleting the kit files the manifest lists";
const AGENT_CONFIG_NEVER =
  "remove never edits agent configuration (.claude, .codex, .cursor, .gemini, .agents, .mcp.json, at any depth) beyond izzy-ds's own hook entries and skill files: removing a line there can switch a hook on";

// The json-hook-strips `remove` may apply to `spelled`: every emptied container removed, each journal edit's own strip
// (its `created`), and one with the `created` pointers of all of them (Task 16 plans that one). Every one only removes
// izzy-ds entries and containers they leave empty, so a planted `created` can only keep more.
function hookStrips(journal: Journal, spelled: string): Reversal[] {
  const own = journal.entries.flatMap((e) => e.edits).flatMap((e) => (e.path === spelled && e.reverse?.kind === 'json-hook-strip' && e.reverse.marker === IZZY_HOOK_MARKER ? [e.reverse] : []));
  const union = own.every((r) => r.created !== undefined) && own.length > 0 ? [{ ...HOOK_STRIP, created: own.flatMap((r) => r.created ?? []) }] : [];
  return [HOOK_STRIP, ...own, ...union];
}

// True when `after` is a json-hook-strip of `before` (hookStrips): that text, or the same document as written (members
// in the same order, numbers spelled the same) in another layout, such as the exact inverse of the kit's own edit.
function isHookStripResult(before: string, after: string, strips: readonly Reversal[]): boolean {
  const a = readJsonSource(after);
  return strips.some((r) => {
    const stripped = applyReversal(before, r);
    if (stripped === null) return false;
    if (stripped === after) return true;
    const b = readJsonSource(stripped);
    return a.ok && b.ok && sameJsonNode(a.tree, b.tree);
  });
}

// [rule, why] when `remove` may not make this step on agent configuration, else null (rule `remove-hook-host`). The
// step's agent names are its paths, spelled and real, that are agent configuration by name (isAgentConfigPath) or
// through AgentLinks, and every one must permit the step:
// - in the kit's own skill folders (KIT_SKILL_DIRS), only a delete of a kit file the manifest lists;
// - on a HOOK_HOSTS file (letter case ignored), only the json-hook-strip result (an integrate, checked after the
//   journal rule), or a delete of a file a journal entry lists as created whose content strips to nothing;
// - anywhere else, nothing: dropping `disableAllHooks`, a matcher, `permissions.deny` or a line before an agent's
//   frontmatter only deletes content, yet makes a hook run.
// A create is left to the table, which refuses every remove create.
function agentConfigRefusal(
  step: Exclude<ApplyStep, { kind: 'run' | 'set-platform-config' }>,
  cls: PathClass,
  ctx: OwnershipContext,
  journal: Journal,
  spelled: string,
  current: string | undefined,
): [string, string] | null {
  if (step.kind === 'create') return null;
  for (const name of agentNames([step.path, spelled], ctx.links)) {
    if (inKitSkillDir(name)) {
      if (step.kind === 'delete' && cls === 'kit' && Object.hasOwn(ctx.manifest.files, spelled)) continue;
      return ['remove-hook-host', KIT_SKILL_ONLY];
    }
    if (!isHookHost(name)) return ['remove-hook-host', AGENT_CONFIG_NEVER];
    if (step.kind === 'integrate') continue;
    if (step.kind !== 'delete') return ['remove-hook-host', STRIP_ONLY];
    if (!journal.entries.some((e) => e.created.some((c) => c.path === spelled))) return ['remove-hook-host', 'remove deletes a hook host only when a journal entry lists it as created'];
    if (current === undefined || !stripLeavesNothing(current)) return ['remove-hook-host', "remove deletes a hook host only when stripping izzy-ds's hook entries from its content leaves nothing"];
  }
  return null;
}

/**
 * The kit's own managed blocks on protected files (round 7, I-3): Task 7's CODEOWNERS block (CODEOWNERS_MARKER
 * 'izzy-ds', on its three hosts), Task 5's AGENTS.md block (AGENTS_MARKER 'izzy-ds') and its CLAUDE.md import
 * (CLAUDE_IMPORT_MARKER 'izzy-ds-agents'), at the root, exact case. `remove` empties no other block on a protected file,
 * and finalizePlan empties one of these only while it holds what the kit writes now (PlanDraft.kitBlocks).
 */
export const PROTECTED_KIT_BLOCKS: readonly { path: string; marker: string }[] = [
  { path: '.github/CODEOWNERS', marker: 'izzy-ds' },
  { path: 'CODEOWNERS', marker: 'izzy-ds' },
  { path: 'docs/CODEOWNERS', marker: 'izzy-ds' },
  { path: 'AGENTS.md', marker: 'izzy-ds' },
  { path: 'CLAUDE.md', marker: 'izzy-ds-agents' },
];
/** True for one of PROTECTED_KIT_BLOCKS: the kit's own (path, marker) on a protected file, exact case. */
export const isProtectedKitBlock = (p: string, marker: string): boolean => PROTECTED_KIT_BLOCKS.some((b) => b.path === p && b.marker === marker);

/**
 * The kit blocks a planner regenerates (round 8, R7-8): PROTECTED_KIT_BLOCKS, plus Task 4's `.gitignore` block
 * (STATE_IGNORE_MARKER 'izzy-ds-state') and Task 12's PRODUCT.md product facts (PRODUCT_FACTS_MARKER 'izzy-ds-product'),
 * whose text is fixed or derived from config. init, adopt, sync and update replace one of these without asking only
 * while it holds that text (PlanDraft.kitBlocks); anything else needs confirmation.
 */
export const REGENERATED_KIT_BLOCKS: readonly { path: string; marker: string }[] = [
  ...PROTECTED_KIT_BLOCKS,
  { path: '.gitignore', marker: 'izzy-ds-state' },
  { path: 'PRODUCT.md', marker: 'izzy-ds-product' },
];
export const isRegeneratedKitBlock = (p: string, marker: string): boolean => REGENERATED_KIT_BLOCKS.some((b) => b.path === p && b.marker === marker);

/** The protected kind of `p`, by name or through AgentLinks ('agent' first), or null. finalizePlan uses it for blocks. */
export function protectedKindVia(p: string, links: AgentLinks): ProtectedKind | null {
  const kinds = new Set(linkedNames([p], links).map(protectedKind));
  return kinds.has('agent') ? 'agent' : kinds.has('automation') ? 'automation' : null;
}

const PROTECTED_WHY: Record<'agent' | 'automation', string> = {
  agent:
    "remove changes VS Code and Copilot agent files (AGENTS.md, CLAUDE.md, .github/hooks, .github/agents, .vscode/mcp.json, …) only by deleting a kit file the manifest records, emptying izzy-ds's own managed block, or deleting a file it created once that is empty: removing a line there can switch a hook on",
  automation:
    "remove changes CI, automation and review-policy files (.github/workflows, CODEOWNERS, hook managers, …) only by deleting a kit file the manifest records, emptying izzy-ds's own managed block, or deleting a file it created once that is empty: removing a line there can switch a job on or weaken review",
};

// [rule, why] when `remove` may not make this step on a protected file (protectedKind, by spelled or real path or
// through AgentLinks), else null. Allowed there (round 6, R5-5): a delete of a kit file whose digest is the manifest's,
// an emptied managed block (the table's own rule), and a delete of a file a journal entry lists as created whose
// content (from assertPlanAllowed) is empty apart from whitespace, the host whose izzy-ds block is gone. Refused with
// `remove-hook-host` for an agent file and `remove-protected` for automation and review policy. A create, a managed
// block and a delete the table refuses anyway are left to the table, so they keep its rule.
function protectedRefusal(
  step: Exclude<ApplyStep, { kind: 'run' | 'set-platform-config' }>,
  cls: PathClass,
  ctx: OwnershipContext,
  journal: Journal,
  spelled: string,
  current: string | undefined,
): [string, string] | null {
  if (step.kind === 'create' || (step.kind === 'managed-block' && step.block !== '')) return null; // the table's rules
  const kinds = new Set(linkedNames([step.path, spelled], ctx.links).map(protectedKind));
  const kind = kinds.has('agent') ? 'agent' : kinds.has('automation') ? 'automation' : null;
  if (kind === null) return null;
  const refusal: [string, string] = [kind === 'agent' ? 'remove-hook-host' : 'remove-protected', PROTECTED_WHY[kind]];
  // an emptied block: only the kit's own (path, marker), matched by the spelled path (round 7, I-3); a host that isn't a
  // project file is the table's refusal (managed-block-class)
  if (step.kind === 'managed-block') return cls !== 'project' || isProtectedKitBlock(spelled, step.marker) ? null : refusal;
  if (step.kind === 'integrate') return refusal;
  if (cls === 'kit') return Object.hasOwn(ctx.manifest.files, spelled) && ctx.manifest.files[spelled]!.digest === step.digest ? null : refusal;
  if (cls !== 'project' || !journal.entries.some((e) => e.created.some((c) => c.path === spelled))) return null;
  return current !== undefined && current.trim() === '' ? null : refusal;
}

// assertAllowed for `step`, whose path may be the real path of `spelled`: the class comes from step.path, journal
// and manifest entries are matched by `spelled`. `current` is the content a remove delete of a hook host deletes.
function checkStep(
  command: LifecycleCommand,
  step: ApplyStep,
  own: Ownership,
  journal: Journal,
  spelled: string,
  current: string | undefined,
  manifestKey: string = spelled,
): void {
  const setup = command === 'init' || command === 'adopt';
  if (step.kind === 'run') {
    if (command === 'migrate') {
      if (step.command.length !== 2 || step.command[0] !== 'izzy-ds' || step.command[1] !== 'build') {
        refuse(command, step, 'migrate-build', "migrate runs only 'izzy-ds build'");
      }
    } else if (command === 'sync') {
      refuse(command, step, 'run', 'sync runs no commands');
    } else if (setup && step.command[0] === 'izzy-ds' && step.command[1] === 'build' && !step.command.slice(2).some((a) => a.startsWith(ONLY_WRITE))) {
      // Codex pass 5 U1-3/U3-1/U4-3. Invariant: a setup plan's build writes outside tokens-dist/ only what the plan named, so its
      // step always carries --only-write= (setup.ts emits it, `--only-write=` when nothing is written outside tokens-dist/); one
      // without it was saved by an earlier unreleased revision and is refused before any write. A rollback never asks.
      refuse(
        command,
        step,
        'setup-build',
        `a setup plan's build names what it writes outside ${OUTPUT_DIR}/ (--only-write=); this plan was made by an earlier revision of izzy-ds: plan the setup again (the same command, with the same options), then apply`,
      );
    }
    return;
  }
  if (step.kind === 'set-platform-config') {
    if (!setup) refuse(command, step, 'set-platform-config', 'only init and adopt change platform config');
    return;
  }

  if (!isProjectEditPath(step.path)) {
    refuse(command, step, 'repo-path', "not a repo-relative path izzy-ds may edit (no segment ending in '.' or ' ', no ':', '~<digits>', control character, non-NFC text or aliasing letter such as 'ſ' or 'ß')");
  }
  if (step.kind === 'create' && step.owner === 'kit' && !isKitAuthoredPath(step.path)) {
    refuse(command, step, 'repo-path', "a kit file needs a kit-authored path (ASCII letters, digits, '.', '_', '-', '[' and ']', no segment ending in '.')");
  }
  const cls = own.classify(step.path, manifestKey);
  if (cls === 'state') refuse(command, step, 'state', 'izzy-ds state files are never plan steps');
  if (cls === 'build-only') refuse(command, step, 'build-only', 'only izzy-ds build writes this file');
  const ctx = CONTEXT.get(own) ?? NO_CONTEXT;
  if (command === 'remove') {
    const refusal = agentConfigRefusal(step, cls, ctx, journal, spelled, current) ?? protectedRefusal(step, cls, ctx, journal, spelled, current);
    if (refusal) refuse(command, step, refusal[0], refusal[1]);
  }
  // sync's generated files: the mirror under .izzy-ds/home/ and a consumer's root copies
  const mirrored = step.path.startsWith(`${HOME_DIR}/`) || (own.role === 'consumer' && consumerCopyPaths(own.packageDir).includes(step.path));

  switch (step.kind) {
    case 'create': {
      if (cls !== 'project' && cls !== step.owner) refuse(command, step, 'owner-mismatch', `the step declares ${step.owner}, but the path is ${cls}`);
      if (step.owner === 'project' && !setup) refuse(command, step, 'project-create', 'only init and adopt create project files');
      if (step.owner === 'generated' && !setup && !(command === 'sync' && mirrored)) {
        refuse(command, step, 'generated-create', "only init and adopt create generated files; sync only its mirror under .izzy-ds/home/ and a consumer's root copies");
      }
      if (step.owner === 'kit' && !setup && command !== 'update') refuse(command, step, 'kit-create', 'only init, adopt and update create kit files');
      return;
    }
    case 'record': {
      if (cls !== 'kit') refuse(command, step, 'record-class', `only a kit file's digest is recorded, and this path is ${cls}`);
      if (!setup && command !== 'update') refuse(command, step, 'kit-create', 'only init, adopt and update record kit files');
      return;
    }
    case 'integrate': {
      if (cls !== 'project') refuse(command, step, 'integrate-class', `integration edits go only into project files, and this one is ${cls}`);
      const refusal = integrateRefusal(command, step, own, journal, spelled);
      if (refusal) refuse(command, step, refusal[0], refusal[1]);
      // a hook host's one remove edit, once the journal rule allows it: the json-hook-strip result
      if (command === 'remove' && agentNames([step.path, spelled], ctx.links).some(isHookHost) && !isHookStripResult(step.before, step.after, hookStrips(journal, spelled))) {
        refuse(command, step, 'remove-hook-host', STRIP_ONLY);
      }
      return;
    }
    case 'managed-block': {
      if (cls !== 'project') refuse(command, step, 'managed-block-class', `managed blocks go only into project files, and this one is ${cls}`);
      if (setup || command === 'update') return;
      if (command === 'sync') {
        if (step.marker === 'izzy-ds' && CODEOWNERS_HOSTS.includes(spelled)) return; // by the spelled name (fix 2b)
        refuse(command, step, 'sync-codeowners', "sync writes only the 'izzy-ds' block in CODEOWNERS");
      }
      if (command === 'remove') {
        if (step.block === '') return;
        refuse(command, step, 'remove-empty-block', 'remove only empties managed blocks');
      }
      refuse(command, step, 'managed-block', `${command} writes no managed blocks`);
    }
    case 'delete': {
      if (cls === 'kit') {
        if (command === 'update' || command === 'remove') return;
        refuse(command, step, 'kit-delete', 'only update and remove delete kit files');
      }
      if (cls === 'generated') {
        if (command === 'sync' && mirrored && fold(step.path) !== fold(HOME_ARTIFACT)) return;
        refuse(command, step, 'generated-delete', `only sync deletes generated files: its mirror under ${HOME_DIR}/ (never ${HOME_ARTIFACT}) and a consumer's root copies`);
      }
      if (command === 'remove' && journal.entries.some((e) => e.created.some((c) => c.path === spelled))) return;
      refuse(command, step, 'project-delete', 'only remove deletes a project file, and only one a journal entry lists as created');
    }
  }
}
