import { z } from 'zod';
import { readTextSafe } from './safe-fs.js';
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

export class ConfigError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'ConfigError';
    this.field = field;
  }
}

const level = z.enum(['observe', 'baseline', 'strict']);
const platform = z.enum(['web', 'ios', 'android']);
const gap = z.strictObject({ unit: z.string(), reason: z.string() });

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

// A glob is repo-relative POSIX: no absolute form, no drive prefix, no '\', no '..' segment.
function isPosixGlob(g: string, allowComponent: boolean): boolean {
  if (g === '' || g.startsWith('/') || /^[A-Za-z]:/.test(g) || g.includes('\\') || /[\u0000-\u001f\u007f]/.test(g)) return false;
  if (g.split('/').some((s) => s === '..')) return false;
  return allowComponent || !g.includes('<component>');
}
const globs = (allowComponent = false) =>
  z
    .array(
      z.string().refine((g) => isPosixGlob(g, allowComponent), {
        message: allowComponent
          ? 'must be a repo-relative POSIX glob (no leading "/", no "..", no "\\")'
          : 'must be a repo-relative POSIX glob (no leading "/", no "..", no "\\", no "<component>")',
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

function isHomeUrl(u: string): boolean {
  if (u === '' || u.startsWith('-')) return false;
  // git transport-helper syntax `<transport>::<address>` (ext::, fd::) has '::' before any '/'. A '::' after one,
  // as in an https URL's IPv6 host (https://[::1]/x.git), is not that syntax.
  const helper = u.indexOf('::');
  if (helper !== -1 && (u.indexOf('/') === -1 || helper < u.indexOf('/'))) return false;
  if (u.startsWith('https://')) return true;
  if (u.includes('://')) return false;
  const colon = u.indexOf(':');
  if (colon !== -1 && (u.indexOf('/') === -1 || colon < u.indexOf('/'))) return false; // scp-style host:path, drive letters
  return true;
}

const homePin = z.strictObject({
  url: z.string().refine(isHomeUrl, { message: 'must be an https:// URL or a local path' }),
  ref: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/@-]*$/, 'must be a git ref name'),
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
  reason: z.string(),
  date: z.string().refine(isRealDate, { message: 'must be a real date written YYYY-MM-DD' }),
});

const schema = z
  .strictObject({
    version: z.literal(1),
    role: z.enum(['home', 'consumer', 'both']),
    prefix: z.string().regex(/^[a-z][a-z0-9]*$/, 'must match /^[a-z][a-z0-9]*$/'),
    sourceLocale: bcp47,
    locales: z.array(bcp47),
    a11yLevel: z.enum(['AA', 'AAA']),
    core: z.strictObject({ level, gaps: z.array(gap).default([]) }),
    platforms: z.strictObject({ web: platformConfig.optional(), ios: platformConfig.optional(), android: platformConfig.optional() }).default({}),
    outputs: z.array(platform).default([]),
    outputOptions: z.strictObject({ web: z.unknown().optional(), ios: z.unknown().optional(), android: z.unknown().optional() }).default({}),
    packageDir: z
      .string()
      .default('.')
      .refine((p) => p === '.' || /^(?!.*\\)(?![A-Za-z]:)(?!\/)(?:(?!\.\.?(?:\/|$))[^/]+)(?:\/(?!\.\.?(?:\/|$))[^/]+)*$/.test(p), {
        message: 'must be "." or a repo-relative POSIX directory without ".." segments',
      }),
    globalStyles: globs(),
    home: homePin.optional(),
    levelChanges: z.array(levelChange).default([]),
  })
  .superRefine((c, ctx) => {
    if (!c.locales.includes(c.sourceLocale)) {
      ctx.addIssue({ code: 'custom', path: ['locales'], message: 'must include sourceLocale' });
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
  return result.data as Config;
}

export async function loadConfig(root: string): Promise<Config> {
  let text: string;
  try {
    text = await readTextSafe(root, CONFIG_PATH);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError('(file)', `${CONFIG_PATH} not found`);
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
