// Which iOS rendered rules a spec's rendered-exceptions may cover (issue #173): the audit types of Apple's accessibility
// audit, by the ids the test kit gives them (native/ios/IzzyDSTestKit/Sources/IzzyDSUITestKit/AuditRecorder.swift).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { iosAdapter } from '../../../src/adapters/ios/index.js';

const verdict = (rule: string) => iosAdapter.renderedExceptionRules?.(rule);
const RECORDER = 'native/ios/IzzyDSTestKit/Sources/IzzyDSUITestKit/AuditRecorder.swift';

describe('ios renderedExceptionRules', () => {
  it('allows every audit type the test kit names, and the kit names no other', () => {
    const table = /let auditTypeTable[^=]*=\s*\[([\s\S]*?)\n\]/.exec(readFileSync(RECORDER, 'utf8'))?.[1];
    const names = [...(table ?? '').matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!).sort();
    expect(names).toEqual(['contrast', 'dynamic-type', 'element-detection', 'hit-region', 'sufficient-element-description', 'text-clipped', 'trait']);
    for (const name of names) expect([name, verdict(`ios/a11y-${name}`)]).toEqual([name, { allowed: true }]);
  });

  it.each([
    'ios/snapshot-mismatch', 'ios/snapshot-missing', // the kit's picture comparison: record the reference again instead
    'ios/target-size', // the kit's own measurement
    'ios/font-not-registered', // the kit's own check
    'ios/rendered-exception-unmatched',
    'web/axe/color-contrast',
    'ios/a11y-', 'ios/a11y-contrast/x', 'xios/a11y-contrast',
  ])('refuses %s', (rule) => {
    expect(verdict(rule)).toEqual({ allowed: false, why: "only Apple's accessibility audit, ios/a11y-<type>, can be excepted on ios" });
  });

  // a misspelt type is refused, never left to match nothing; ios/a11y-raw-<n> is an audit type this kit does not know
  it.each(['contarst', 'Contrast', 'raw-4', 'constructor'])('refuses ios/a11y-%s, which is not an audit type the kit judges', (type) => {
    expect(verdict(`ios/a11y-${type}`)).toEqual({ allowed: false, why: `${type} is not one of the audit types izzy-ds runs on ios` });
  });
});
