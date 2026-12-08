// PR #29 review F01: devDependencyPinsStep, the adapters' tool pins as one planned edit of package.json, with
// devDependencyStep's rules for each. Every package.json text here is a test input.
import { describe, expect, it } from 'vitest';
import { devDependencyPinsStep } from '../../src/lifecycle/wire/deps.js';

const PKG = '{\n  "name": "site",\n  "devDependencies": {\n    "astro": "7.4.2",\n    "typescript": "6.0.3"\n  }\n}\n';

describe('devDependencyPinsStep', () => {
  it('adds each pin in its sorted place and changes no other byte', () => {
    const step = devDependencyPinsStep(PKG, [['stylelint', '17.16.0'], ['@playwright/test', '1.64.1']]);
    expect(step).toEqual({
      kind: 'integrate',
      path: 'package.json',
      before: PKG,
      after: '{\n  "name": "site",\n  "devDependencies": {\n    "@playwright/test": "1.64.1",\n    "astro": "7.4.2",\n    "stylelint": "17.16.0",\n    "typescript": "6.0.3"\n  }\n}\n',
      description: 'Pin stylelint 17.16.0, @playwright/test 1.64.1 as dev dependencies in package.json',
    });
  });

  it('creates devDependencies when there is none, under packageDir', () => {
    const step = devDependencyPinsStep('{\n  "name": "site"\n}\n', [['stylelint', '17.16.0'], ['impeccable', '4.7.0']], 'apps/site');
    expect(step).toMatchObject({ path: 'apps/site/package.json', after: '{\n  "name": "site",\n  "devDependencies": {\n    "impeccable": "4.7.0",\n    "stylelint": "17.16.0"\n  }\n}\n' });
  });

  it('replaces a plain semver range with the exact pin, and leaves an exact pin as it is', () => {
    const pkg = '{\n  "devDependencies": {\n    "impeccable": "4.7.0",\n    "stylelint": "^16.0.0"\n  }\n}\n';
    const step = devDependencyPinsStep(pkg, [['stylelint', '17.16.0'], ['impeccable', '4.7.0']]);
    expect(step).toMatchObject({ after: '{\n  "devDependencies": {\n    "impeccable": "4.7.0",\n    "stylelint": "17.16.0"\n  }\n}\n' });
  });

  it("is a Conflict for the team's own spec, a tool under dependencies, and izzy-ds", () => {
    expect(devDependencyPinsStep('{"devDependencies":{"stylelint":"workspace:*"}}', [['stylelint', '17.16.0']])).toEqual({
      path: 'package.json',
      reason: 'devDependencies in package.json has stylelint as "workspace:*", which izzy-ds won\'t overwrite; set it to "17.16.0" or remove it, then run the command again',
    });
    expect(devDependencyPinsStep('{"dependencies":{"stylelint":"17.16.0"}}', [['stylelint', '17.16.0']])).toEqual({
      path: 'package.json',
      reason: 'stylelint is under dependencies in package.json; izzy-ds pins the tools it drives as dev dependencies, so move it to devDependencies or remove it, then run the command again',
    });
    expect(devDependencyPinsStep('{}', [['izzy-ds', '0.0.0']])).toMatchObject({ path: 'package.json' });
    expect(devDependencyPinsStep('{', [['stylelint', '17.16.0']])).toMatchObject({ reason: expect.stringMatching(/isn't valid JSON, so izzy-ds can't add stylelint to it/) });
  });
});
