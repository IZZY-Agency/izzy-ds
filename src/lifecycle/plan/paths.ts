// izzy-ds's own fixed paths, the state class and staging paths. A leaf module: the journal and manifest loaders refuse
// state paths with it, and ownership.ts (which imports both loaders) classifies with it.
import path from 'node:path';
import { UnsafePathError, isRepoPath } from '../../core/safe-fs.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError } from './types.js';

export const JOURNAL_PATH = '.izzy-ds/journal.json';
export const MANIFEST_PATH = '.izzy-ds/manifest.json';
export const STAGING_ROOT = '.izzy-ds/staging';
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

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
// 'ſ' -> 's', 'ﬁ' -> 'fi', 'ẞ' and 'ß' -> 'ss', a decomposed 'é' -> 'é'. Defence in depth behind the two path classes.
export const fold = (s: string): string => s.normalize('NFC').toLowerCase().toUpperCase().toLowerCase();

/** The PlanError for a directory where izzy-ds reads a file (its journal, manifest, registry or config). */
export function directoryInTheWay(p: string): PlanError {
  return new PlanError('invalid', `${p} is a directory, not a file; fix or delete ${p}, then plan again`);
}

/** The PlanError for a file where izzy-ds needs a folder (`.izzy-ds`, when it reads its journal or manifest). */
export function fileInTheWay(dir: string): PlanError {
  return new PlanError('invalid', `${dir} is a file, not a directory; fix or delete ${dir}, then plan again`);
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
/** The folders izzy-ds copies its skill into (Task 5's SKILL_DIRS): the only agent configuration it owns. */
export const KIT_SKILL_DIRS: readonly string[] = ['.claude/skills/izzy-ds', '.agents/skills/izzy-ds', '.cursor/skills/izzy-ds'];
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
 * folder and the folder's own path, dot entries included, the way Plan 0's expandRepoGlobs reads a folder exclude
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
];
// Never a plan step, a backup or a kit file: git's own files (hooks run code) and installed packages.
const STATE_SEGMENTS = new Set(['.git', 'node_modules']);

/** True for izzy-ds's own state files, and any path with a `.git` or `node_modules` segment (letter case ignored). */
export function isStatePath(p: string): boolean {
  return p.split('/').some((s) => STATE_SEGMENTS.has(fold(s))) || STATE.some((g) => inClassGlob(p, g, true));
}
