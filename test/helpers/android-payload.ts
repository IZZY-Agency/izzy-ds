// Which Android files the tests that need Gradle work on: IZZY_DS_ANDROID_PAYLOAD=1 is native-dist/android, the payload
// ci.yml's android-native job unpacked, as a user gets it; unset, on a developer machine, is the repository's source.
// Any other value, or none in CI, is refused: a test that quietly took the source would prove nothing about what ships.
import { isCI } from '../../src/core/env.js';

export function androidPayload(env: NodeJS.ProcessEnv): boolean {
  const value = env['IZZY_DS_ANDROID_PAYLOAD'];
  if (value === '1') return true;
  if (value !== undefined) throw new Error(`IZZY_DS_ANDROID_PAYLOAD is ${JSON.stringify(value)}; set it to 1 (native-dist/android), or leave it out for the repository's source`);
  if (isCI(env)) throw new Error('IZZY_DS_ANDROID_PAYLOAD is not set, and in CI these tests run on the unpacked payload only; set it to 1');
  return false;
}
