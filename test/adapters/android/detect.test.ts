import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectAndroid, findGradleRoot } from '../../../src/adapters/android/detect.js';

const fixture = (n: string) => path.join(import.meta.dirname, '../../fixtures/android/detect', n);

describe('android detection', () => {
  it('compose-app is detected, with its Gradle root', async () => {
    expect(await detectAndroid(fixture('compose-app'))).toBe(true);
    expect(await findGradleRoot(fixture('compose-app'))).toBe('android');
  });
  it('a JVM-only Gradle project is not Android', async () => {
    expect(await findGradleRoot(fixture('jvm-only'))).toBe('.');
    expect(await detectAndroid(fixture('jvm-only'))).toBe(false);
  });
  it('an empty directory has neither', async () => {
    expect(await detectAndroid(fixture('empty'))).toBe(false);
    expect(await findGradleRoot(fixture('empty'))).toBeNull();
  });
});
