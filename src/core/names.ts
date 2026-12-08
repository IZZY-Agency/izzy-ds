// Token names and how each platform spells them (Plan 0 Task 7). Plans 1, 4, 5 and 6 rely on these rules verbatim.
import { kotlinIdentifier, swiftIdentifier, EscapeError } from './escape.js';
import type { Platform } from './types.js';

export const TOKEN_NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;

export type DtcgType =
  | 'color'
  | 'dimension'
  | 'fontFamily'
  | 'fontWeight'
  | 'duration'
  | 'cubicBezier'
  | 'number'
  | 'strokeStyle'
  | 'border'
  | 'transition'
  | 'shadow'
  | 'gradient'
  | 'typography';

export interface PlatformNames {
  web: string;
  ios: string;
  android: string;
}

export type NameToken = { name: string; type: DtcgType; tier?: 'semantic' | 'component' };

export type DesignMdSection = 'colors' | 'typography' | 'rounded' | 'spacing' | 'components';

export function isValidTokenName(name: string): boolean {
  return TOKEN_NAME.test(name);
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Splits on `-` and drops empty parts; the first part stays as is, the rest get a capital. */
function lowerCamel(parts: string[]): string {
  return parts.map((p, i) => (i === 0 ? p : cap(p))).join('');
}

/** Swift resolves `X.Type`, `X.Protocol`, `X.Self`, `X.self` and `X.init` specially, so no member can have these names. */
const SWIFT_SPECIAL_TYPES = new Set(['Type', 'Protocol', 'Self']);
const SWIFT_SPECIAL_MEMBERS = new Set(['self', 'init']);

/** `prefix` is not validated here; config validation owns it. */
export function platformNames(name: string, type: DtcgType, prefix: string): PlatformNames {
  if (!isValidTokenName(name)) throw new Error(`invalid token name ${JSON.stringify(name)}`);
  const segments = name.split('.');
  if (segments.length < 2) {
    throw new Error(`token ${JSON.stringify(name)} has one segment; a UI token needs a group and a name`);
  }
  const [group, ...rest] = segments as [string, ...string[]];
  if (group === 'color' && type !== 'color') {
    throw new Error(`token ${JSON.stringify(name)} has type ${type}, but a color.* token needs type color`);
  }
  if (group === 'typography' && type !== 'typography') {
    throw new Error(`token ${JSON.stringify(name)} has type ${type}, but a typography.* token needs type typography`);
  }

  const groupParts = group.split('-').filter(Boolean);
  const groupLower = lowerCamel(groupParts);
  const groupUpper = cap(groupLower);
  let camel = lowerCamel(rest.flatMap((s) => s.split('-')).filter(Boolean));
  if (/^[0-9]/.test(camel)) camel = groupLower + camel;

  swiftIdentifier(camel);
  kotlinIdentifier(camel);
  if (SWIFT_SPECIAL_MEMBERS.has(camel)) {
    throw new EscapeError(`not usable as a Swift member: ${JSON.stringify(camel)} is resolved specially (X.${camel})`);
  }
  kotlinIdentifier(`Ds${groupUpper}`);

  let ios: string;
  if (group === 'color') ios = `Color.ds.${camel}`;
  else if (group === 'typography') ios = `Font.ds.${camel}`;
  else {
    swiftIdentifier(groupUpper);
    if (SWIFT_SPECIAL_TYPES.has(groupUpper)) {
      throw new EscapeError(`not usable as a Swift type name: DS.${groupUpper} is resolved specially`);
    }
    ios = `DS.${groupUpper}.${camel}`;
  }
  return {
    web: `--${prefix}-${name.replace(/\./g, '-')}`,
    ios,
    android: `Ds${groupUpper}.${camel}`,
  };
}

export class NameCollisionError extends Error {
  readonly names: [string, string];
  readonly platform: Platform | 'design-md';
  constructor(names: [string, string], platform: Platform | 'design-md', message?: string) {
    super(message ?? `tokens ${names[0]} and ${names[1]} collide on ${platform}`);
    this.name = 'NameCollisionError';
    this.names = names;
    this.platform = platform;
  }
}

function firstCollision(
  entries: { token: string; key: string }[],
  platform: Platform | 'design-md',
  label: (key: string) => string,
): void {
  const seen = new Map<string, string>();
  for (const { token, key } of entries) {
    const other = seen.get(key);
    if (other !== undefined) {
      throw new NameCollisionError(
        [other, token],
        platform,
        `tokens ${other} and ${token} collide on ${platform}: both are ${label(key)}`,
      );
    }
    seen.set(key, token);
  }
}

export function assertNoCollisions(tokens: NameToken[], prefix: string): void {
  const names = tokens.map((t) => ({ name: t.name, names: platformNames(t.name, t.type, prefix) }));
  for (const platform of ['web', 'ios', 'android'] as const) {
    firstCollision(
      names.map((n) => ({ token: n.name, key: n.names[platform] })),
      platform,
      (k) => k,
    );
  }
  checkDesignMdCollisions(tokens);
}

export function designMdName(name: string): string {
  const segments = name.split('.');
  if (segments.length < 2) throw new Error(`token ${JSON.stringify(name)} has one segment; it has no DESIGN.md name`);
  return segments.slice(1).join('-');
}

export function designMdSection(name: string, type: DtcgType, tier?: 'semantic' | 'component'): DesignMdSection | null {
  if (tier === 'component') return 'components';
  if (type === 'color') return 'colors';
  if (type === 'typography') return 'typography';
  if (name.startsWith('radius.')) return 'rounded';
  if (name.startsWith('space.')) return 'spacing';
  return null;
}

/**
 * Two tokens in one DESIGN.md section with the same `designMdName`. Component-tier tokens are skipped: the
 * `components` section is keyed `components.<component>.<prop>`, so `button.background` and `card.background`
 * don't clash there (Plan 1 guards that projection).
 */
export function checkDesignMdCollisions(tokens: NameToken[]): void {
  const bySection = new Map<DesignMdSection, { token: string; key: string }[]>();
  for (const t of tokens) {
    const section = designMdSection(t.name, t.type, t.tier);
    if (section === null || section === 'components') continue;
    const list = bySection.get(section) ?? [];
    list.push({ token: t.name, key: designMdName(t.name) });
    bySection.set(section, list);
  }
  for (const [section, entries] of bySection) {
    firstCollision(entries, 'design-md', (k) => `${section}.${k} in DESIGN.md`);
  }
}
