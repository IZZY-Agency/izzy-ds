// UPDATE_EXAMPLE_KIT (example-kit.ts). The environments are test inputs.
import { describe, expect, it } from 'vitest';
import { updatesExampleKit } from './example-kit.js';

describe('updatesExampleKit', () => {
  it('is off unless it is asked for, in CI too', () => {
    for (const env of [{}, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { UPDATE_EXAMPLE_KIT: '0' }]) expect(updatesExampleKit(env)).toBe(false);
  });
  it('is on when a developer asks for it', () => {
    for (const env of [{}, { CI: 'false' }, { GITHUB_ACTIONS: '' }]) expect(updatesExampleKit({ ...env, UPDATE_EXAMPLE_KIT: '1' })).toBe(true);
  });
  it.each([{ CI: 'true' }, { CI: '1' }, { GITHUB_ACTIONS: 'true' }])('is refused under %j, where the test must judge what is committed', (env) => {
    expect(() => updatesExampleKit({ ...env, UPDATE_EXAMPLE_KIT: '1' })).toThrow('UPDATE_EXAMPLE_KIT=1 writes the example again and is refused in CI');
  });
});
