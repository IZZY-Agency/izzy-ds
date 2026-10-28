// The rendered unit id grammar Plans 4-6 emit, and the one parser for it.
// <platform>:rendered:<component>/<state>@<brand>,<appearance>,<direction>,<textSize>,<locale>[#<check>]
// Every part is encodeURIComponent-encoded.
import { SPEC_NAME } from '../spec/parse.js';
import type { Platform, RenderConfig } from '../core/types.js';

const enc = encodeURIComponent;

export function renderedUnitId(
  platform: Platform,
  component: string,
  state: string,
  config: RenderConfig,
  check?: string,
): string {
  if (check === '') throw new Error('empty check name'); // `…#` would not parse back
  const key = [config.brand, config.appearance, config.direction, config.textSize, config.locale].map(enc).join(',');
  return `${platform}:rendered:${enc(component)}/${enc(state)}@${key}${check === undefined ? '' : `#${enc(check)}`}`;
}

export interface ParsedRenderedUnit {
  platform: Platform;
  component: string; // decoded
  state: string; // decoded
  configKey: string; // the raw (still encoded) text after '@', up to '#'
  config: RenderConfig | null; // decoded when configKey is the five-part form; otherwise null
  check?: string; // decoded text after '#'
}

const UNIT = /^(web|ios|android):rendered:([^/@#]+)\/([^@#]+)@([^#]+)(?:#(.+))?$/;

export function parseRenderedUnitId(unit: string): ParsedRenderedUnit | null {
  const m = UNIT.exec(unit);
  if (!m) return null;
  const [, platform, rawComponent, rawState, configKey, rawCheck] = m as unknown as [
    string, Platform, string, string, string, string, string | undefined,
  ];
  try {
    const component = decodeURIComponent(rawComponent);
    if (!SPEC_NAME.test(component)) return null;
    const state = decodeURIComponent(rawState);
    const check = rawCheck === undefined ? undefined : decodeURIComponent(rawCheck);
    let config: RenderConfig | null = null;
    const parts = configKey.split(',');
    parts.forEach((p) => decodeURIComponent(p)); // every part must decode, five-part or opaque
    if (parts.length === 5) {
      const [brand, appearance, direction, textSize, locale] = parts.map((p) => decodeURIComponent(p)) as [
        string, string, string, string, string,
      ];
      if ((direction === 'ltr' || direction === 'rtl') && (textSize === 'default' || textSize === 'largest')) {
        config = { brand, appearance, direction, textSize, locale };
      }
    }
    const parsed: ParsedRenderedUnit = { platform, component, state, configKey, config };
    if (check !== undefined) parsed.check = check;
    return parsed;
  } catch {
    return null; // a part fails to decode
  }
}
