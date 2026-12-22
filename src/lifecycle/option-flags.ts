// `--option <platform>.<key>=<value>` (issue #143, ruled 2026-12-21 in question 0tqf2a2): a first setup has no
// .izzy-ds/config.json, so the platform options an install refusal names are given on the command instead. init
// --scaffold and adopt --import / --home take it any number of times; planSetup checks every one before it plans
// anything and writes them into the config it creates (a re-run's must agree with the config on disk).
import type { Adapter } from '../core/adapter.js';
import { CONFIG_PATH } from '../core/config.js';
import { isPlaceholder } from '../core/option-refusal.js';
import type { Platform } from '../core/types.js';
import { PlanError } from './plan/types.js';

export interface OptionFlag {
  /** the flag's value as given, which a retry prints back */
  text: string;
  platform: string;
  key: string;
  value: string;
}

/** The flag as commander declares it, its help after the phrase saying which forms take it, and its collector. */
export const OPTION_FLAG = '--option <platform.key=value>';
export const OPTION_HELP =
  'any number of times: a platform option written into the config the setup creates (for example android.module=:app or ios.appTarget=MyApp); on a re-run it must agree with the config';
export const collectOption = (value: string, previous: string[] | undefined): string[] => [...(previous ?? []), value];

export const optionPath = (platform: string, key: string): string => `platforms.${platform}.options.${key}`;

/** Each `--option` split at its first "." and its first "="; the same key twice is kept once, or refused with two values. */
export function parseOptionFlags(texts: readonly string[]): OptionFlag[] {
  const out: OptionFlag[] = [];
  for (const text of texts) {
    const dot = text.indexOf('.');
    const eq = text.indexOf('=');
    if (dot < 1 || eq < dot + 2) {
      throw new PlanError(
        'invalid',
        `--option ${JSON.stringify(text)} is not <platform>.<key>=<value> (for example --option android.module=:app); the platform and the key are split at the first "." and the first "="`,
      );
    }
    const flag = { text, platform: text.slice(0, dot), key: text.slice(dot + 1, eq), value: text.slice(eq + 1) };
    // review codex-1 #4: a placeholder pasted as printed is refused before anything is planned
    if (isPlaceholder(flag.value)) {
      throw new PlanError('invalid', `--option ${text}: ${flag.value} is a placeholder from a command izzy-ds printed; put your own value in its place (the refusal that printed it says what the value is)`);
    }
    const same = out.find((f) => f.platform === flag.platform && f.key === flag.key);
    if (same === undefined) out.push(flag);
    else if (same.value !== flag.value) {
      throw new PlanError('invalid', `--option ${same.text} and --option ${text} give ${optionPath(flag.platform, flag.key)} two values; give it once`);
    }
  }
  return out;
}

type Kind = 'string' | 'boolean' | 'number' | 'list' | 'object';
interface Def {
  type: string;
  innerType?: { _zod: { def: Def } };
  in?: { _zod: { def: Def } };
  shape?: Record<string, { _zod: { def: Def } }>;
}
const WRAPPERS = new Set(['optional', 'default', 'prefault', 'nullable', 'readonly', 'catch', 'nonoptional']);

// A zod 4 schema's own definition, with the wrappers that only add a default or allow absence taken off
function bare(schema: unknown): Def {
  let def = (schema as { _zod: { def: Def } })._zod.def;
  for (;;) {
    if (WRAPPERS.has(def.type) && def.innerType !== undefined) def = def.innerType._zod.def;
    else if (def.type === 'pipe' && def.in !== undefined) def = def.in._zod.def;
    else return def;
  }
}

function kindOf(def: Def): Kind {
  if (def.type === 'boolean') return 'boolean';
  if (def.type === 'number' || def.type === 'int') return 'number';
  if (def.type === 'array' || def.type === 'tuple' || def.type === 'set') return 'list';
  if (def.type === 'object' || def.type === 'record' || def.type === 'map') return 'object';
  return 'string';
}

/**
 * The options of each platform, typed by the adapter's options schema: a string as given, a boolean from true/false, a
 * number from digits. Refused (PlanError 'invalid'): a platform not in `chosen`, a key the schema doesn't have, a list or
 * an object (not taken in this version), and a value the schema refuses, with the schema's own message.
 */
export function checkOptionFlags(flags: readonly OptionFlag[], chosen: readonly Platform[], adapters: readonly Adapter[]): Map<Platform, Record<string, unknown>> {
  const out = new Map<Platform, Record<string, unknown>>();
  for (const f of flags) {
    const refuse = (why: string) => new PlanError('invalid', `--option ${f.text}: ${why}`);
    const platform = chosen.find((p) => p === f.platform);
    const adapter = adapters.find((a) => a.platform === platform);
    if (platform === undefined || adapter === undefined) throw refuse(`this run sets up ${chosen.length === 0 ? 'no platform' : chosen.join(', ')}, not ${f.platform}`);
    const shape = bare(adapter.optionsSchema).shape ?? {};
    const key = f.key.split('.')[0]!;
    const field = Object.hasOwn(shape, key) ? shape[key] : undefined;
    const at = optionPath(platform, key);
    if (field === undefined) {
      const takes = Object.keys(shape).filter((k) => !['list', 'object'].includes(kindOf(bare(shape[k]))));
      throw refuse(`the ${platform} adapter has no option ${JSON.stringify(f.key)}; --option takes ${takes.join(', ')}`);
    }
    const kind = kindOf(bare(field));
    if (kind === 'list' || kind === 'object') {
      throw refuse(`${at} is ${kind === 'list' ? 'a list' : 'an object'}, which --option does not take in this version; set up without it, then edit ${at} in ${CONFIG_PATH}`);
    }
    if (key !== f.key) throw refuse(`the ${platform} adapter has no option ${JSON.stringify(f.key)}`);
    let value: unknown = f.value;
    if (kind === 'boolean') {
      if (f.value !== 'true' && f.value !== 'false') throw refuse(`${at} is true or false`);
      value = f.value === 'true';
    } else if (kind === 'number') {
      if (!/^[0-9]+$/.test(f.value)) throw refuse(`${at} is a number, written in digits`);
      value = Number(f.value);
    }
    const parsed = adapter.optionsSchema.safeParse({ [key]: value });
    const issue = parsed.success ? undefined : parsed.error.issues.find((i) => i.path[0] === key);
    if (issue !== undefined) throw refuse(`${at}: ${issue.message}`);
    out.set(platform, { ...out.get(platform), [key]: value });
  }
  return out;
}

/** The given `--option` values with `<platform>.<key>=<value>` in place of any given for that key (a refusal's retry). */
export function withOption(texts: readonly string[] | undefined, platform: string, key: string, value: string): string[] {
  const others = parseOptionFlags(texts ?? []).filter((f) => f.platform !== platform || f.key !== key).map((f) => f.text);
  return [...others, `${platform}.${key}=${value}`];
}
