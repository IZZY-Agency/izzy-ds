import { describe, expect, it } from 'vitest';
import { iosOptionsSchema, iosOutputOptionsSchema } from '../../../src/adapters/ios/options.js';

// Test inputs: literal option objects, not a real project's settings.
const base = {
  project: 'ios/App.xcodeproj',
  scheme: 'App',
  appTarget: 'App',
  bundleId: 'agency.izzy.example',
  catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }],
  snapshots: 'ios/IzzyDSSnapshots',
};
type Schema = typeof iosOptionsSchema | typeof iosOutputOptionsSchema;
const issuesOf = (schema: Schema, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('iosOptionsSchema', () => {
  it('applies defaults', () => {
    const o = iosOptionsSchema.parse(base);
    expect(o.simulator).toEqual({ device: 'iPhone 17', runtime: 'iOS 27.0' });
    expect(o.testKit).toBe('.izzy-ds/ios/IzzyDSTestKit');
    expect(o.timeouts).toEqual({ buildMinutes: 20, testMinutes: 60 });
    expect('brand' in o).toBe(false);
    expect(o.workspace).toBeUndefined();
  });

  it('takes a workspace, a brand and an absolute developerDir', () => {
    const o = iosOptionsSchema.parse({ ...base, workspace: 'ios/App.xcworkspace', brand: 'izzy', developerDir: '/Applications/Xcode.app/Contents/Developer' });
    expect([o.workspace, o.brand, o.developerDir]).toEqual(['ios/App.xcworkspace', 'izzy', '/Applications/Xcode.app/Contents/Developer']);
  });

  it.each([
    ['an unknown key', { extra: 1 }, ''],
    ['systemFontRoles (a generation option)', { systemFontRoles: [] }, ''],
    ['tokensPackage (the path is derived)', { tokensPackage: 'x' }, ''],
    ['brand ../x', { brand: '../x' }, 'brand'],
    ['brand a/b', { brand: 'a/b' }, 'brand'],
    ['brand with a backslash', { brand: 'a\\b' }, 'brand'],
    ['brand .', { brand: '.' }, 'brand'],
    ['project ../x.xcodeproj', { project: '../x.xcodeproj' }, 'project'],
    ['project without .xcodeproj', { project: 'ios/App' }, 'project'],
    ['an absolute project', { project: '/ios/App.xcodeproj' }, 'project'],
    ['workspace without .xcworkspace', { workspace: 'ios/App.xcodeproj' }, 'workspace'],
    ['bundleId "my app"', { bundleId: 'my app' }, 'bundleId'],
    ['bundleId with one segment', { bundleId: 'app' }, 'bundleId'],
    ['catalogBuilds []', { catalogBuilds: [] }, 'catalogBuilds'],
    // review D12: a value xcodebuild could read as an option, or one with a control character
    ['scheme -showBuildSettings', { scheme: '-showBuildSettings' }, 'scheme'],
    ['scheme with a NUL', { scheme: 'App\u0000' }, 'scheme'],
    ['scheme with a newline', { scheme: 'App\nB' }, 'scheme'],
    ['a catalogBuilds scheme -x', { catalogBuilds: [{ scheme: '-x', destination: 'generic/platform=iOS' }] }, 'catalogBuilds.0.scheme'],
    ['a catalogBuilds destination -x', { catalogBuilds: [{ scheme: 'App', destination: '-x' }] }, 'catalogBuilds.0.destination'],
    ['a catalogBuilds destination with a tab', { catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS\t' }] }, 'catalogBuilds.0.destination'],
    ['developerDir Xcode.app', { developerDir: 'Xcode.app' }, 'developerDir'],
    ['snapshots ../x', { snapshots: '../x' }, 'snapshots'],
    ['testKit /abs', { testKit: '/abs' }, 'testKit'],
    ['timeouts 0', { timeouts: { buildMinutes: 0, testMinutes: 60 } }, 'timeouts.buildMinutes'],
  ])('rejects %s, naming the field', (_name, over, field) => {
    const issues = issuesOf(iosOptionsSchema, { ...base, ...over });
    expect(issues.length).toBeGreaterThan(0);
    if (field === '') {
      expect(issues.join('\n')).toMatch(/unrecognized key/i);
      expect(issues.join('\n')).toContain(Object.keys(over)[0]!);
    } else {
      expect(issues.some((i) => i.startsWith(`${field}:`))).toBe(true);
    }
  });
});

describe('iosOutputOptionsSchema', () => {
  it('defaults to no system font roles and every brand', () => {
    expect(iosOutputOptionsSchema.parse({})).toEqual({ systemFontRoles: [] });
    expect(iosOutputOptionsSchema.parse({ brands: ['fixture-a'], systemFontRoles: ['typography.body.md'] }))
      .toEqual({ brands: ['fixture-a'], systemFontRoles: ['typography.body.md'] });
  });

  it.each([
    ['an unknown key', { brand: 'x' }, ''],
    ['brands []', { brands: [] }, 'brands'],
    ['brands [a/b]', { brands: ['a/b'] }, 'brands.0'],
    ['brands [x, x]', { brands: ['x', 'x'] }, 'brands'],
    ['systemFontRoles [Typography.Body]', { systemFontRoles: ['Typography.Body'] }, 'systemFontRoles.0'],
  ])('rejects %s, naming the field', (_name, input, field) => {
    const issues = issuesOf(iosOutputOptionsSchema, input);
    expect(issues.length).toBeGreaterThan(0);
    if (field === '') expect(issues.join('\n')).toMatch(/unrecognized key.*brand/i);
    else expect(issues.some((i) => i.startsWith(`${field}:`))).toBe(true);
  });
});
