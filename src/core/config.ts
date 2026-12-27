import path from 'node:path';
import { z } from 'zod';
import { isRepoPath, readTextSafe } from './safe-fs.js';
import { setUpWithInit } from './setup-guide.js';
import type { Gap, Level, Platform, Scope, ScopePolicy } from './types.js';

export const CONFIG_PATH = '.izzy-ds/config.json';

export interface LevelChange {
  scope: Scope;
  from: Level;
  to: Level;
  reason: string;
  date: string; // YYYY-MM-DD
}
export interface PlatformConfig {
  level: Level;
  gaps: Gap[];
  source: string[]; // globs of UI source files for this platform
  generated: string[]; // globs of generated files (exempt from source rules)
  components: string[]; // globs of shared component files that must each have a spec
  galleries: string[]; // globs of state-gallery and fixture files; '<component>' stands for a spec name
  translations: string[]; // globs of translation files, a global input of the dependency graph
  options?: unknown; // validated by the platform adapter's optionsSchema
}
export interface HomePin {
  url: string;
  ref: string;
  commit: string;
  digest: string;
}
export interface Config {
  version: 1;
  role: 'home' | 'consumer' | 'both';
  prefix: string;
  sourceLocale: string;
  locales: string[];
  a11yLevel: 'AA' | 'AAA';
  core: { level: Level; gaps: Gap[] };
  platforms: Partial<Record<Platform, PlatformConfig>>;
  outputs: Platform[];
  outputOptions: Partial<Record<Platform, unknown>>;
  packageDir: string;
  globalStyles: string[];
  home?: HomePin;
  levelChanges: LevelChange[];
}

/** The field of a ConfigError about the config file as a whole (it isn't there): no field of it is at fault. */
export const FILE_FIELD = '(file)';

/**
 * A config the kit can't use: `<field>: <message>`, the field a dotted path into the config (`platforms.web.gaps`), or
 * `(root)` for its top-level value. A file-level error (FILE_FIELD) is its message alone: its message names the file.
 */
export class ConfigError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(field === FILE_FIELD ? message : `${field}: ${message}`);
    this.name = 'ConfigError';
    this.field = field;
  }
}

const level = z.enum(['observe', 'baseline', 'strict']);
const platform = z.enum(['web', 'ios', 'android']);
// Spec §7.1: every gap and level change says why.
const reason = z.string().refine((r) => r.trim() !== '', { message: 'must give a reason' });
const gap = z.strictObject({ unit: z.string(), reason });

// An array whose entries are all different, compared by `key`: a repeat is reported at its own index, with its value.
const unique = <T extends z.ZodType<string>>(item: T, key: (x: string) => string = (x) => x) =>
  z.array(item).superRefine((xs, ctx) => {
    const keys = xs.map(key);
    keys.forEach((k, i) => {
      if (keys.indexOf(k) !== i) ctx.addIssue({ code: 'custom', path: [i], message: `duplicate value ${JSON.stringify(xs[i])}` });
    });
  });

const bcp47 = z.string().refine(
  (v) => {
    try {
      Intl.getCanonicalLocales(v);
      return v !== '';
    } catch {
      return false;
    }
  },
  { message: 'must be a BCP 47 language tag' },
);

// True when the glob segment `s` can match the name '..'. A pattern the matcher refuses counts as one that can.
function canMatchDotDot(s: string): boolean {
  try {
    return path.posix.matchesGlob('..', s);
  } catch {
    return true;
  }
}

// A glob is repo-relative POSIX. This validation is defence in depth, not the boundary: containment is structural,
// because walkRepo (src/core/glob.ts) walks only the repo and never hands a config glob to fs.glob. Composed
// alternatives can still pass it (`{.,x}{.,y}/**`, `@(.|x)@(.|y)/**`) and match nothing outside the repo there. It
// refuses the forms that would make fs.glob walk outside the repo, and a few that silently match nothing:
// - an absolute form, a drive prefix, '\', control characters;
// - '..' anywhere: braces and extglobs (`{..,src}/x`, `@(..)/x`) can make a '..' segment out of one that isn't a
//   segment as written;
// - a '/' or a drive prefix straight after '{', ',', '(' or '|': an absolute alternative (`{/etc,src}/**`,
//   `+(/tmp|src)/x`, `{C:/x,src}/**`);
// - a character class in a segment that can match '..' (`[.][.]/*`): the class matches the '.';
// - a '.' that starts a segment (at the start or right after '/') followed by '{' or '(' (`.{.,x}/*`): the group can
//   add the second '.'. A '.' inside a segment (`*.{ts,tsx}`) is fine;
// - a '.' segment (`./src/**`) or an empty one (`src//x/**`, a trailing '/'), as in isRepoPath: walked paths never
//   contain one, so the glob would match nothing;
// - a brace group with an empty alternative followed by '/' (`{,x}/etc/**` can name `/etc`).
function isPosixGlob(g: string, allowComponent: boolean): boolean {
  if (g === '' || g.startsWith('/') || /^[A-Za-z]:/.test(g) || g.includes('\\') || /[\u0000-\u001f\u007f]/.test(g)) return false;
  if (g.includes('..')) return false;
  if (/[{,(|](?:\/|[A-Za-z]:)/.test(g)) return false;
  if (g.split('/').some((s) => s.includes('[') && canMatchDotDot(s))) return false;
  if (/(?:^|\/)\.[{(]/.test(g)) return false;
  if (g.split('/').some((s) => s === '.' || s === '')) return false;
  if ([...g.matchAll(/\{([^{}]*)\}\//g)].some((m) => m[1]!.split(',').includes(''))) return false;
  return allowComponent || !g.includes('<component>');
}
/** Whether the config takes `g` as a glob of its `source`, `generated`, `components` or `translations`. */
export const isConfigGlob = (g: string): boolean => isPosixGlob(g, false);
const GLOB_RULES = 'no leading "/" or drive prefix, no "\\", no ".." anywhere, no alternative that starts with "/" or ' +
  'a drive prefix, no character class in a segment that can match "..", no "{" or "(" right after a segment\'s leading ".", ' +
  'no "." or empty segment (no "//", no trailing "/"), no empty "{…}" alternative before "/"';
const globs = (allowComponent = false) =>
  z
    .array(
      z.string().refine((g) => isPosixGlob(g, allowComponent), {
        message: `must be a repo-relative POSIX glob (${GLOB_RULES}${allowComponent ? '' : ', no "<component>"'})`,
      }),
    )
    .default([]);

const platformConfig = z.strictObject({
  level,
  gaps: z.array(gap).default([]),
  source: globs(),
  generated: globs(),
  components: globs(),
  galleries: globs(true),
  translations: globs(),
  options: z.unknown().optional(),
});

/** HomePin.url's rule: an https:// URL with a host and no credentials, or a local POSIX path (Plan 3's sync reuses it). */
export function isHomeUrl(u: string): boolean {
  if (u === '' || u.startsWith('-')) return false;
  // Raw control characters (a newline splits a log line or an argument) and '\' (Windows and UNC paths).
  if (/[\u0000-\u001f\u007f\\]/.test(u)) return false;
  // git transport-helper syntax `<transport>::<address>` (ext::, fd::) has '::' before any '/'. A '::' after one,
  // as in an https URL's IPv6 host (https://[::1]/x.git), is not that syntax.
  const helper = u.indexOf('::');
  if (helper !== -1 && (u.indexOf('/') === -1 || helper < u.indexOf('/'))) return false;
  if (u.startsWith('https://')) {
    // A host, and no `userinfo@`: config files are committed, so credentials don't belong in them.
    const authority = u.slice('https://'.length).split(/[/?#]/, 1)[0]!;
    if (authority === '' || authority.includes('@')) return false;
    try {
      return new URL(u).hostname !== '';
    } catch {
      return false;
    }
  }
  if (u.includes('://')) return false;
  if (u.startsWith('//')) return false; // //server/share is a UNC path on Windows
  const colon = u.indexOf(':');
  if (colon !== -1 && (u.indexOf('/') === -1 || colon < u.indexOf('/'))) return false; // scp-style host:path, drive letters
  return true;
}

// A branch or tag name that `git check-ref-format --allow-onelevel` accepts, from a narrower character set. The
// regex already refuses a leading '-', '.' or '/', space, control characters and each of ~ ^ : ? * [ \ and '{'.
export function isGitRef(r: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/@-]*$/.test(r)) return false;
  if (r.includes('..') || r.includes('@{') || r === '@' || r.endsWith('/') || r.endsWith('.')) return false;
  // no empty component ('//'), and no component that starts with '.' or ends with '.lock'
  return r.split('/').every((c) => c !== '' && !c.startsWith('.') && !c.endsWith('.lock'));
}

const homePin = z.strictObject({
  url: z.string().refine(isHomeUrl, { message: 'must be an https:// URL with a host and no credentials, or a local POSIX path' }),
  ref: z.string().refine(isGitRef, { message: 'must be a git ref name' }),
  commit: z.string().regex(/^[0-9a-f]{40}$/, 'must be 40 lowercase hex characters'),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be sha256:<64 lowercase hex characters>'),
});

const isRealDate = (d: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, da));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === da;
};

const levelChange = z.strictObject({
  scope: z.enum(['core', 'web', 'ios', 'android']),
  from: level,
  to: level,
  reason,
  date: z.string().refine(isRealDate, { message: 'must be a real date written YYYY-MM-DD' }),
});

const schema = z
  .strictObject({
    version: z.literal(1),
    role: z.enum(['home', 'consumer', 'both']),
    prefix: z.string().regex(/^[a-z][a-z0-9]*$/, 'must match /^[a-z][a-z0-9]*$/'),
    sourceLocale: bcp47,
    locales: unique(bcp47, (l) => l.toLowerCase()), // BCP 47 tags are case-insensitive
    a11yLevel: z.enum(['AA', 'AAA']),
    core: z.strictObject({ level, gaps: z.array(gap).default([]) }),
    platforms: z.strictObject({ web: platformConfig.optional(), ios: platformConfig.optional(), android: platformConfig.optional() }).default({}),
    outputs: unique(platform).default([]),
    outputOptions: z.strictObject({ web: z.unknown().optional(), ios: z.unknown().optional(), android: z.unknown().optional() }).default({}),
    packageDir: z
      .string()
      .default('.')
      .refine((p) => p === '.' || isRepoPath(p), {
        message: 'must be "." or a repo-relative POSIX directory (no "..", ".", or empty segment, no "\\", no control characters)',
      }),
    globalStyles: globs(),
    home: homePin.optional(),
    levelChanges: z.array(levelChange).default([]),
  })
  .superRefine((c, ctx) => {
    // Gaps are allowed at observe (recorded there before the move to baseline: Plan 3 readiness) and baseline, where
    // they excuse a not-run unit; strict ignores gaps, so listing one is a mistake (design §7.1).
    const scopes: [PropertyKey[], { level: Level; gaps: Gap[] } | undefined][] = [
      [['core'], c.core],
      ...(['web', 'ios', 'android'] as const).map((p): [PropertyKey[], { level: Level; gaps: Gap[] } | undefined] => [['platforms', p], c.platforms[p]]),
    ];
    for (const [at, policy] of scopes) {
      if (policy?.level === 'strict' && policy.gaps.length > 0) {
        ctx.addIssue({ code: 'custom', path: [...at, 'gaps'], message: 'gaps are allowed at levels observe and baseline, not at strict (design §7.1)' });
      }
    }
    if (!c.locales.includes(c.sourceLocale)) {
      // Two spellings of one tag stay refused; naming both is the fix a reader needs (issue #105, M05).
      const other = c.locales.find((l) => l.toLowerCase() === c.sourceLocale.toLowerCase());
      const message = other === undefined
        ? 'must include sourceLocale'
        : `must spell sourceLocale the same way: sourceLocale is ${c.sourceLocale}, locales has ${other}`;
      ctx.addIssue({ code: 'custom', path: ['locales'], message });
    }
    if (c.role === 'consumer' && c.home === undefined) {
      ctx.addIssue({ code: 'custom', path: ['home'], message: 'is required when role is "consumer"' });
    }
    if (c.role !== 'consumer' && c.home !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['home'], message: `is not allowed when role is "${c.role}"` });
    }
    if (c.role === 'consumer') {
      if (c.outputs.length > 0) ctx.addIssue({ code: 'custom', path: ['outputs'], message: 'must be empty when role is "consumer"' });
    } else {
      const missing = Object.keys(c.platforms).filter((p) => !c.outputs.includes(p as Platform));
      if (missing.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['outputs'], message: `must include every platform in platforms (missing: ${missing.join(', ')})` });
      }
    }
  });

function fieldOf(path: readonly PropertyKey[]): string {
  const f = path.map(String).join('.');
  return f === '' ? '(root)' : f;
}

export function parseConfig(json: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new ConfigError('(root)', `not valid JSON: ${(err as Error).message}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    if (issue.code === 'unrecognized_keys') {
      throw new ConfigError(fieldOf([...issue.path, issue.keys[0]!]), `unknown key ${JSON.stringify(issue.keys[0])}`);
    }
    throw new ConfigError(fieldOf(issue.path), issue.message);
  }
  return result.data;
}

/** The error loadConfig throws when `root` has no config (a reader that already found it absent throws the same). */
export async function configNotFound(root: string): Promise<ConfigError> {
  return new ConfigError(FILE_FIELD, `${CONFIG_PATH} not found; ${await setUpWithInit(root)}`);
}

export async function loadConfig(root: string): Promise<Config> {
  let text: string;
  try {
    text = await readTextSafe(root, CONFIG_PATH);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw await configNotFound(root);
    }
    throw err;
  }
  return parseConfig(text);
}

export function policiesOf(config: Config): Partial<Record<Scope, ScopePolicy>> {
  const out: Partial<Record<Scope, ScopePolicy>> = { core: { level: config.core.level, gaps: config.core.gaps } };
  for (const p of ['web', 'ios', 'android'] as const) {
    const pc = config.platforms[p];
    if (pc) out[p] = { level: pc.level, gaps: pc.gaps };
  }
  return out;
}
