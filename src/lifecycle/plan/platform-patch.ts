import type { PlanStep, UncoveredUnit } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { prettyJson, readJsonSpans } from '../json.js';
import { addMember, indentOf, leadOf, styleOf, type ObjectSpan } from '../json-edit.js';

export class PlatformPatchError extends Error {
  readonly platform: Platform;
  constructor(platform: Platform, message: string) {
    super(`platforms.${platform}: ${message}`);
    this.name = 'PlatformPatchError';
    this.platform = platform;
  }
}

type Patch = Extract<PlanStep, { kind: 'set-platform-config' }>['patch'];

// platforms.<platform> in `text`, which mergePlatformPatch has already read as an object
function platformObject(text: string, platform: Platform): ObjectSpan {
  const read = readJsonSpans(text);
  const platforms = read.ok && read.tree.kind === 'object' ? read.tree.members.find((m) => m.key === 'platforms')?.value : undefined;
  const obj = platforms?.kind === 'object' ? platforms.members.find((m) => m.key === platform)?.value : undefined;
  if (obj === undefined || obj.kind !== 'object') throw new PlatformPatchError(platform, 'platform is not configured');
  return obj;
}

// Example finding 3: a surgical text edit. Only the members of platforms.<platform> whose value the patch changes are
// replaced (or added after the last member); every other byte, the team's layout included, stays as written, the way
// wire/deps.ts edits package.json. A member whose value already equals the patch's is left as written.
export function mergePlatformPatch(configText: string, platform: Platform, patch: Patch): string {
  const read = readJsonSpans(configText);
  if (!read.ok) {
    let why = read.reason === 'duplicate-key' ? 'it repeats a key' : 'it nests too deeply';
    try {
      JSON.parse(configText);
    } catch (e) {
      why = (e as Error).message;
    }
    throw new PlatformPatchError(platform, `config is not valid JSON (${why})`);
  }
  const current = platformObject(configText, platform);
  const style = styleOf(configText, read.tree as ObjectSpan);
  const valueText = (value: unknown, indent: string) => JSON.stringify(value, null, style.unit).split('\n').join(style.eol + indent);
  // replacements apply from the end of the text, so each span read above still holds
  const replaced: { start: number; end: number; text: string }[] = [];
  const added: [string, unknown][] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const own = current.members.find((m) => m.key === key);
    if (own === undefined) added.push([key, value]);
    else if (prettyJson(JSON.parse(configText.slice(own.value.start, own.value.end))) !== prettyJson(value)) {
      replaced.push({ start: own.value.start, end: own.value.end, text: valueText(value, indentOf(leadOf(configText, own))) });
    }
  }
  let text = configText;
  for (const r of replaced.sort((x, y) => y.start - x.start)) text = text.slice(0, r.start) + r.text + text.slice(r.end);
  // added members go after the last one, in the patch's order, laid out as the object's own members are
  for (const [key, value] of added) {
    const obj = platformObject(text, platform);
    text = addMember(text, obj, key, (indent) => valueText(value, indent), style, obj.members.length);
  }
  return text;
}

/**
 * Gives the platform one gap per unit its install can't run (design §7.1): baseline excuses a not-run unit that a gap
 * names, strict refuses gaps, so a platform at `strict` (init's) is set up at `baseline`; one at `observe` (adopt's) stays
 * there, and `adopt --baseline` keeps its gaps (issue #97 finding 4). Only for a config this plan is creating; the caller
 * decides that.
 */
export function excusePlatformUnits(configText: string, platform: Platform, uncovered: readonly UncoveredUnit[]): string {
  const parsed = JSON.parse(configText) as { platforms: Record<string, Record<string, unknown>> };
  const current = parsed.platforms[platform];
  if (current === undefined) throw new PlatformPatchError(platform, 'platform is not configured');
  const gaps = [...((current.gaps as { unit: string; reason: string }[] | undefined) ?? [])];
  for (const u of uncovered) if (!gaps.some((g) => g.unit === u.unit)) gaps.push({ unit: u.unit, reason: u.reason });
  parsed.platforms[platform] = { ...current, level: current.level === 'strict' ? 'baseline' : current.level, gaps };
  return JSON.stringify(parsed, null, 2) + '\n';
}
