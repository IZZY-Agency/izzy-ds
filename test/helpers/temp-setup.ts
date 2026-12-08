// A vitest setup file (vitest.config.ts): it runs before each test file, so this afterAll ends every file, after the
// file's own. It removes the temp folders made outside a test (test/helpers/temp.ts).
import { afterAll } from 'vitest';
import { removeFileTemps } from './temp.js';

afterAll(() => removeFileTemps());
