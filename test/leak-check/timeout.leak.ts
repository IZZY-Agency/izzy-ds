// The leak check's probe (check.mjs; never part of the suite, which takes only *.test.ts): a test that times out on
// purpose, with a temp folder made in it and one made in a beforeAll. test/helpers/temp.ts must remove both: the first
// through onTestFinished, which vitest runs even after a timeout, the second after the file. Folder names are test
// inputs.
import { beforeAll, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';

beforeAll(() => {
  tempDir('izzy-leak-probe-file-');
});

it('times out on purpose, holding a temp folder', { timeout: 200 }, async () => {
  tempDir('izzy-leak-probe-test-');
  await new Promise((resolve) => setTimeout(resolve, 2_000));
});
