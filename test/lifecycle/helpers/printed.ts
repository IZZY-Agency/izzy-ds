// PR #21 fix round 2d: the pinned izzy-ds the apply engine prints in its ways out (cliCommand) for a test repo with no
// local install at this version: `npx izzy-ds@<kitVersion>`. The follow helper maps it back to the test's CLI.
import { kitVersion } from '../../../src/lifecycle/package.js';

export const CLI = `npx izzy-ds@${kitVersion()}`;
