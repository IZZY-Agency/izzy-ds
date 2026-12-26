// A folder of its own for each run of the rendered stage (Playwright's, and the Storybook pass's), under RUNS_DIR. Its name
// says which process on which host made it, so that a later run can sweep what a stopped one left (sweepRuns).
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { sha256 } from '../../../core/safe-fs.js';
import { runLayout, type RunLayout } from './plan-file.js';

export const hostTag = () => sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);

/** A new run folder's layout (nothing is written yet). */
export const newRun = (): RunLayout => runLayout(`${hostTag()}-${process.pid}-${randomBytes(4).toString('hex')}`);
