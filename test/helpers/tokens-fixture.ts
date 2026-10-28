// Token fixtures for tests. Everything under test/fixtures/tokens/ is a test input, not a real brand: the token
// files say so in their root `$description`, and the kit files (tests/*.json, contrast.json, aliases.json) and
// .izzy-ds/config.json exist only to exercise the kit.
import { cp, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('../fixtures/tokens/', import.meta.url));

/** Copies test/fixtures/tokens/<name> into a fresh os.tmpdir() dir and returns that dir; the caller removes it. */
export async function copyFixture(name: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`not a fixture name: ${JSON.stringify(name)}`);
  const root = await mkdtemp(path.join(os.tmpdir(), `izzy-ds-tokens-${name}-`));
  await cp(path.join(FIXTURES, name), root, { recursive: true });
  return root;
}
