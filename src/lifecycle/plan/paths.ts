// izzy-ds's own fixed paths, the state class and staging paths. A leaf module: the journal and manifest loaders refuse
// state paths with it, and ownership.ts (which imports both loaders) classifies with it.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { UnsafePathError, isRepoPath, sha256 } from '../../core/safe-fs.js';
import { CONFIG_PATH } from '../../core/config.js';
import { HOME_DIR } from '../../core/layout.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type AgentId, type ApplyStep } from './types.js';

export const JOURNAL_PATH = '.izzy-ds/journal.json';
export const MANIFEST_PATH = '.izzy-ds/manifest.json';
export const STAGING_ROOT = '.izzy-ds/staging';
/** The checkout's apply claim (Codex review A1-2): user-dir.ts's withApplyLock holds it, with its `.tmp-*` and `.takeover` siblings. */
export const APPLY_CLAIM_PATH = '.izzy-ds/apply.lock';
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * The temp name izzy-ds gives what it writes or makes for transaction (plan digest) `id` at `rel` (Task 3, rounds 7 and
 * 8): `.izzy-tmp-` and 16 hex of sha256(<id> NUL <kind> NUL <rel>), the same in every run, so a sweep removes exactly
 * these names, recomputed, never a pattern (a team's `.izzy-tmp-*` entry stays). The apply's files and folders in the
 * plan's folders, and the journal, the manifest, plan.json and plan.diff in `.izzy-ds`, are written under it.
 */
export function tempNameFor(id: string, kind: 'file' | 'dir', rel: string): string {
  return `.izzy-tmp-${sha256(`${id}\0${kind}\0${rel}`).slice('sha256:'.length, 'sha256:'.length + 16)}`;
}

/**
 * `.izzy-ds/staging/<hex>`: an apply's backup directory for the plan digest `planId` (`sha256:<hex>`). Only the hex
 * part is used, so the path holds no `:` (not allowed in a Windows file name).
 */
export function stagingDir(planId: string): string {
  if (!DIGEST_PATTERN.test(planId)) throw new Error(`${JSON.stringify(planId)} is not a plan digest (sha256:<64 lowercase hex>)`);
  return `${STAGING_ROOT}/${planId.slice('sha256:'.length)}`;
}

/** Where an apply backs up repo path `p` for plan `planId`: `.izzy-ds/staging/<hex>/<p>`. */
export function backupPath(planId: string, p: string): string {
  if (!isProjectEditPath(p)) throw new UnsafePathError(p, `${JSON.stringify(p)} is not a path izzy-ds may edit`);
  return `${stagingDir(planId)}/${p}`;
}

// Full case folding after NFC, close to what a case-insensitive APFS or NTFS volume treats as the same name:
// 'ſ' -> 's', 'ﬁ' -> 'fi', 'ẞ' and 'ß' -> 'ss', a decomposed 'é' -> 'é'. Default-ignorable characters are dropped first,
// as HFS+ drops U+200C-200F, U+202A-202E, U+206A-206F and U+FEFF when it looks a name up (round 6, R5-1): a link named
// `.claude`+ZWNJ is `.claude` there. Defence in depth behind the two path classes; it only tightens matching.
export const fold = (s: string): string =>
  s
    .normalize('NFC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase();

/**
 * Whether a read failed because the path is a directory: the EISDIR of a plain read, or safe-fs's own refusal (its
 * reads take only a regular file, and name a directory as `"<rel>" is a directory, not a regular file`).
 */
export function isDirectoryRead(e: unknown): boolean {
  if ((e as NodeJS.ErrnoException | null)?.code === 'EISDIR') return true;
  return e instanceof UnsafePathError && e.message === `${JSON.stringify(e.path)} is a directory, not a regular file`;
}

/** The PlanError for a directory where izzy-ds reads a file (its journal, manifest, registry or config). */
export function directoryInTheWay(p: string): PlanError {
  return new PlanError('invalid', `${p} is a directory, not a file; fix or delete ${p}, then plan again`);
}

/** The PlanError for a file where izzy-ds needs a folder (`.izzy-ds`, when it reads its journal or manifest). */
export function fileInTheWay(dir: string): PlanError {
  return new PlanError('invalid', `${dir} is a file, not a directory; fix or delete ${dir}, then plan again`);
}

/**
 * For a read of a file in `.izzy-ds` that found nothing (ENOENT): fileInTheWay('.izzy-ds') when `.izzy-ds` under `root`
 * is there but isn't a folder. POSIX says ENOTDIR for a file on the way; Windows says ENOENT, so only this tells.
 */
export async function assertStateDirNotFile(root: string): Promise<void> {
  const st = await stat(path.join(root, '.izzy-ds')).catch(() => null);
  if (st !== null && !st.isDirectory()) throw fileInTheWay('.izzy-ds');
}

// Agent configuration (round 5, F5). Anything in these folders, at any depth, can switch an agent's hooks or
// permissions: settings files, and the frontmatter of agent and skill definitions. An agent started in a subfolder
// reads that folder's, so `web/.claude/settings.json` counts too. Matched by folded path segment.
const AGENT_CONFIG_DIRS = new Set(['.claude', '.codex', '.cursor', '.gemini', '.agents']);
const AGENT_CONFIG_FILES = new Set(['.mcp.json']); // '.cursor/mcp.json' is under .cursor
/** True for a folded segment naming an agent configuration folder or file (`.claude`, …, `.mcp.json`). */
export function isAgentConfigName(segment: string): boolean {
  const f = fold(segment);
  return AGENT_CONFIG_DIRS.has(f) || AGENT_CONFIG_FILES.has(f);
}
/**
 * True for a path under `**\/.claude/**`, `**\/.codex/**`, `**\/.cursor/**`, `**\/.gemini/**` or `**\/.agents/**` (the
 * folder's own path included), or a `**\/.mcp.json`: letter case ignored, at any depth.
 */
export function isAgentConfigPath(p: string): boolean {
  const segments = p.split('/');
  return segments.some((s, i) => AGENT_CONFIG_DIRS.has(fold(s)) || (i === segments.length - 1 && AGENT_CONFIG_FILES.has(fold(s))));
}
// Files where a deletion can switch automation on or weaken review (round 6, R5-5): CI and automation config (an
// `if: false` line, a hook manager's skip list) and review policy (CODEOWNERS lines). Root paths, letter case ignored.
const AUTOMATION_FILES: readonly string[] = [
  '.github/workflows/**',
  '.github/actions/**',
  '.gitlab-ci.yml',
  '.gitlab/**',
  '.circleci/**',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  'Jenkinsfile',
  '.buildkite/**',
  '.husky/**',
  'lefthook.yml',
  '.lefthook.yml',
  '.pre-commit-config.yaml',
  'CODEOWNERS',
  '.github/CODEOWNERS',
  'docs/CODEOWNERS',
];
// The VS Code and GitHub Copilot agent files outside the agent folders, as VS Code's agent customisation docs name
// them (code.visualstudio.com/docs/agent-customization: hooks, MCP servers, custom instructions, prompt files,
// custom agents, agent skills). Hooks: `.github/hooks/*.json`, and `hooks` in custom-agent frontmatter. MCP servers:
// `.vscode/mcp.json`. Instructions: `.github/copilot-instructions.md`, `.github/instructions/**`, `AGENTS.md` (nested
// ones too) and `CLAUDE.md`. Prompts: `.github/prompts`. Agents: `.github/agents`. Skills: `.github/skills`. Workspace
// settings (`.vscode/settings.json`) move or switch off those locations (`chat.hookFilesLocations`, `chat.useHooks`,
// `chat.agentFilesLocations`, …). The `.claude`, `.agents` and `.mcp.json` locations the docs also name are agent
// configuration already.
const VSCODE_AGENT_FILES: readonly string[] = [
  '.github/hooks/**',
  '.github/agents/**',
  '.github/prompts/**',
  '.github/instructions/**',
  '.github/skills/**',
  '.github/copilot-instructions.md',
  '.vscode/mcp.json',
  '.vscode/settings.json',
];
// Instruction files an agent loads wherever they sit (round 7, I-4): AGENTS.md (VS Code, nested ones too), Codex's
// AGENTS.override.md (read before AGENTS.md in each folder; round 8, R7-7), CLAUDE.md and CLAUDE.local.md (Claude Code's
// memory docs load both, in subfolders too). And `*.code-workspace`, which holds workspace
// settings like `.vscode/settings.json` (round 7, M-1). Matched by folded file name at any depth.
const AGENT_FILE_NAMES = new Set(['agents.md', 'agents.override.md', 'claude.md', 'claude.local.md']);
const isAgentFileName = (segment: string): boolean => AGENT_FILE_NAMES.has(fold(segment)) || fold(segment).endsWith('.code-workspace');
export type ProtectedKind = 'agent' | 'automation';
/**
 * `agent` for a VS Code or Copilot agent file (VSCODE_AGENT_FILES; `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md` and
 * `*.code-workspace` at any depth), `automation` for CI, automation or review-policy config (AUTOMATION_FILES), else
 * null. Letter case ignored. `remove` changes these only by deleting a kit file the manifest records, emptying the
 * kit's own managed block, or deleting a host it created once empty; a manifest never makes them kit.
 */
export function protectedKind(p: string): ProtectedKind | null {
  const segments = p.split('/');
  if (isAgentFileName(segments[segments.length - 1]!) || VSCODE_AGENT_FILES.some((g) => inClassGlob(p, g, true))) return 'agent';
  return AUTOMATION_FILES.some((g) => inClassGlob(p, g, true)) ? 'automation' : null;
}
// The root entries whose links readAgentLinks records besides agent configuration: the protected roots above.
const WATCHED_ROOTS = new Set(
  ['.github', '.gitlab', '.circleci', '.buildkite', '.husky', '.vscode', '.gitlab-ci.yml', 'azure-pipelines.yml', 'bitbucket-pipelines.yml', 'Jenkinsfile', 'lefthook.yml', '.lefthook.yml', '.pre-commit-config.yaml', 'CODEOWNERS', 'docs/CODEOWNERS'].map(fold),
);
// The protected project files a manifest may never make kit (ownership.ts's PROTECTED) that the agent and automation
// roots don't already cover, at the repo root (round 9, I-1).
const WATCHED_PROJECT_FILES = new Set(['.izzy-ds/config.json', '.izzy-ds/baseline.json', '.izzy-ds/codeowners', 'PRODUCT.md', '.gitignore'].map(fold));
// Protected project folders: `tokens` and `specs` at the root and under packageDir; `gradle` (its libs.versions.toml) at
// any depth, as isProtectedProjectPath protects it.
const WATCHED_PROJECT_DIRS = new Set(['tokens', 'specs']);
/**
 * True for a path whose link readAgentLinks records (and, for a folder, whose inside it searches for links): agent
 * configuration by name at any depth; `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and
 * `*.code-workspace` at any depth; the protected roots (`.github`, `.vscode`, `Jenkinsfile`, `docs/CODEOWNERS`, …); and
 * every protected project name (round 9, I-1): the PROTECTED files, `tokens` and `specs` at the root and under
 * `packageDir`, `gradle` at any depth, and `package.json` by name at any depth.
 */
export function isWatchedPath(p: string, packageDir = '.'): boolean {
  const segments = p.split('/');
  const last = segments[segments.length - 1]!;
  const f = fold(p);
  const atRoot = (name: string) => f === name || (packageDir !== '.' && f === fold(`${packageDir}/${name}`));
  return (
    isAgentConfigName(last) ||
    isAgentFileName(last) ||
    WATCHED_ROOTS.has(f) ||
    WATCHED_PROJECT_FILES.has(f) ||
    [...WATCHED_PROJECT_DIRS].some(atRoot) ||
    fold(last) === 'gradle' ||
    fold(last) === 'package.json'
  );
}

// The text kinds the kit itself edits by lines (round 7, M-1), taken from the plans' integrate and managed-block
// targets: TOML, YAML, Markdown, `.gitignore`, CODEOWNERS, `.properties`, Gradle and Kotlin scripts, Swift and plain
// text, plus three files a platform adapter edits: Xcode's `project.pbxproj` (Plan 5 Task 10), `AndroidManifest.xml`
// (Plan 6 Task 11) and `astro.config.*` (Plan 4 Task 15).
const LINE_EXTENSIONS = new Set(['toml', 'yml', 'yaml', 'md', 'properties', 'gradle', 'kts', 'swift', 'txt']);
const LINE_FILES = new Set(['.gitignore', 'CODEOWNERS', 'project.pbxproj', 'AndroidManifest.xml']);
/** True for a file the kit edits by lines, so a reversal there may be compared line by line (isStrictSubtraction). */
export function isLineKind(p: string): boolean {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return LINE_FILES.has(base) || (dot > 0 && LINE_EXTENSIONS.has(base.slice(dot + 1).toLowerCase())) || /^astro\.config\.(mjs|js|cjs|ts|mts|cts)$/.test(base);
}

/**
 * Why a home file at `p` (repo-relative in the home) can't be mirrored into a consumer, or null (Codex review A1-10): its
 * mirror at `.izzy-ds/home/<p>`, and a root copy at `p`, are steps of a sync plan, so `p` must pass the plan's rule for
 * them (isProjectEditPath: no case-fold-unstable letters such as ß, no default-ignorable characters, no device names, no
 * trailing dot or space), and must not be a state path (isStatePath: a `.git` or `node_modules` segment in any case, or
 * izzy-ds's own state such as `.izzy-ds/cache/`; Codex re-check R1-8), which the plan's ownership classifies as `state`
 * and refuses as a step. The home's artifact producer and parser ask it, so a home never publishes a file no consumer
 * can sync.
 */
export function mirrorPathProblem(p: string): string | null {
  const destinations = [`${HOME_DIR}/${p}`, p];
  if (destinations.every((d) => isProjectEditPath(d) && !isStatePath(d))) return null;
  return `${JSON.stringify(p)} can't be mirrored into a consumer: a sync plan refuses that name (a letter whose case fold differs from its lowercase, such as ß, an invisible or control character, a Windows device name, a trailing dot or space, or a .git, node_modules or .izzy-ds state folder); rename it in the home`;
}

/**
 * The folder each agent's copy of the izzy-ds skill goes in (Task 5): the one mapping (Codex review A1-15) the installer
 * (wire/skill.ts), the kit-skill-folder check below and the kit create globs (ownership.ts) all derive from.
 */
export const SKILL_DIRS: Readonly<Record<AgentId, string>> = {
  'claude-code': '.claude/skills/izzy-ds',
  codex: '.agents/skills/izzy-ds',
  cursor: '.cursor/skills/izzy-ds',
};
/** The folders izzy-ds copies its skill into (SKILL_DIRS): the only agent configuration it owns. */
export const KIT_SKILL_DIRS: readonly string[] = Object.values(SKILL_DIRS);
/** True for a path inside one of KIT_SKILL_DIRS, in exact case (the kit class grants writes). */
export function inKitSkillDir(p: string): boolean {
  return KIT_SKILL_DIRS.some((d) => p.startsWith(`${d}/`));
}

// Windows' reserved device names. A segment naming one opens the device whatever extension follows (NUL.txt is NUL);
// Windows drops trailing dots and spaces first, and the spaces before the extension.
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
function isDeviceName(segment: string): boolean {
  const name = segment.replace(/[. ]+$/, '');
  const dot = name.indexOf('.');
  return DEVICE.test((dot === -1 ? name : name.slice(0, dot)).replace(/ +$/, ''));
}

// Kit-authored path segments: the portable POSIX filename characters, plus '[' and ']' for route parameters such as
// Astro's [locale] and Next's [slug].
const KIT_SEGMENT = /^[A-Za-z0-9._\-[\]]+$/;
/**
 * A path the kit names itself: a manifest file key, a kit `create` target, the staging copy of a backup. Each segment
 * matches KIT_SEGMENT, doesn't end in '.' (Windows strips it) and isn't a Windows device name, so no file system can
 * alias it.
 */
export function isKitAuthoredPath(p: string): boolean {
  return isRepoPath(p) && p.split('/').every((s) => KIT_SEGMENT.test(s) && !s.endsWith('.') && !isDeviceName(s));
}

/**
 * A project path the kit edits: an integrate, managed-block or other edit target, a journal path, the backup key that
 * names it, the target of a project or generated `delete`. It passes Plan 0's isRepoPath, and no segment ends in '.'
 * or ' ', holds ':' (an NTFS stream), a '~<digits>' short name, a control character or a default-ignorable character
 * (HFS+ drops U+200C, U+FEFF and the like when it looks a name up, so `.g<U+200C>it` is `.git` there), is a Windows
 * device name, is outside NFC, or has a character whose full case fold isn't its lowercase ('ſ', 'ﬁ', 'ß', 'ẞ': names
 * a folding volume would alias). Spaces, '(', ')', '@' and other NFC Unicode are fine, so `app/(marketing)/layout.tsx`
 * and `My App.xcodeproj` work.
 */
export function isProjectEditPath(p: string): boolean {
  return (
    isRepoPath(p) &&
    p.split('/').every((s) => {
      if (/[. ]$/.test(s) || s.includes(':') || /~\d+/.test(s) || /[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(s) || isDeviceName(s)) return false;
      const nfc = s.normalize('NFC');
      return s === nfc && fold(s) === nfc.toLowerCase();
    })
  );
}

const MAGIC = /[*?[\]{}()!+@\\]/;
const isLiteral = (s: string) => s !== '' && !MAGIC.test(s);

// An exact-case matcher for izzy-ds's own fixed globs: literal characters, `*` within a segment and `**` as a whole
// segment. Node's matchesGlob can't be used for an exact-case match: on macOS it matches wildcard segments without
// regard to case (`IZZY-DS.yml` matches `izzy-ds*.yml`) while literal segments stay exact.
const exactCache = new Map<string, RegExp>();
function exactGlob(glob: string): RegExp {
  let re = exactCache.get(glob);
  if (re) return re;
  const segs = glob.split('/');
  const body = segs
    .map((seg, i) => {
      const last = i === segs.length - 1;
      if (seg === '**') return last ? '.*' : '(?:[^/]+/)*';
      if (/[?[\]{}()!+@\\]/.test(seg) || seg.includes('**')) throw new Error(`unsupported glob for an exact match: ${glob}`);
      return seg.split('*').map((part) => part.replace(/[.^$|\\]/g, '\\$&')).join('[^/]*') + (last ? '' : '/');
    })
    .join('');
  re = new RegExp(`^${body}$`);
  exactCache.set(glob, re);
  return re;
}

/**
 * True when repo path `p` is in the class `glob` names. `foldCase` ignores letter case, as the default macOS and
 * Windows file systems do (`.IZZY-DS/Journal.json` is the journal there); use it only where a match tightens what
 * may happen, never for a class that grants something. Without it the match is exact-case, and `glob` may use only
 * `*` within a segment and `**` as a whole segment. A `<literal>/**` or `**\/<literal>/**` glob means the whole
 * folder and the folder's own path, dot entries included, the way walkRepo (src/core/glob.ts) reads a folder exclude
 * (matchesGlob's `**` skips dot entries, so `.izzy-ds/home/**` alone would miss `.izzy-ds/home/.impeccable/design.json`).
 */
export function inClassGlob(p: string, glob: string, foldCase: boolean): boolean {
  const P = foldCase ? fold(p) : p;
  const G = foldCase ? fold(glob) : glob;
  if (G.endsWith('/**')) {
    const head = G.slice(0, -3);
    if (isLiteral(head)) return P === head || P.startsWith(`${head}/`);
    if (head.startsWith('**/') && isLiteral(head.slice(3))) {
      const dir = head.slice(3);
      return P === dir || P.endsWith(`/${dir}`) || P.startsWith(`${dir}/`) || P.includes(`/${dir}/`);
    }
  }
  return foldCase ? path.posix.matchesGlob(P, G) : exactGlob(G).test(P);
}

const STATE: readonly string[] = [
  PLAN_PATH,
  PLAN_DIFF_PATH,
  JOURNAL_PATH,
  MANIFEST_PATH,
  `${STAGING_ROOT}/**`,
  '**/.izzy-ds/cache/**',
  '.izzy-ds/adoption/**',
  '.izzy-ds/adoption-report.md',
  APPLY_CLAIM_PATH,
  `${APPLY_CLAIM_PATH}/**`,
  `${APPLY_CLAIM_PATH}.*`,
  `${APPLY_CLAIM_PATH}.*/**`,
];
// Never a plan step, a backup or a kit file: git's own files (hooks run code) and installed packages.
const STATE_SEGMENTS = new Set(['.git', 'node_modules']);

/** True for izzy-ds's own state files, and any path with a `.git` or `node_modules` segment (letter case ignored). */
export function isStatePath(p: string): boolean {
  return p.split('/').some((s) => STATE_SEGMENTS.has(fold(s))) || STATE.some((g) => inClassGlob(p, g, true));
}

// The path a step writes: its own, or the config's for set-platform-config; a run step writes none.
export const stepPath = (s: ApplyStep): string | null => (s.kind === 'run' ? null : s.kind === 'set-platform-config' ? CONFIG_PATH : s.path);
