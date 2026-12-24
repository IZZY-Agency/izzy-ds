// The simulator an end-to-end test of the iOS rendered stage needs, looked up before the suite's setup. A Mac without it
// skips the suite and says which device and runtime are missing (or fails, where the Mac tests must run: mac-only.ts).
// Every other trouble of the lookup (simctl failed, two devices of one name) is thrown: it is no missing simulator.
import type { Exec } from '../../src/adapters/ios/exec.js';
import { findSimulator, NoSimulatorError, type Simulator } from '../../src/adapters/ios/rendered/simulator.js';
import { canRun } from './mac-only.js';

export async function simulatorOrSkip(suite: string, device: string, runtime: string, env: Record<string, string>, exec: Exec): Promise<Simulator | null> {
  try {
    return await findSimulator(device, runtime, env, exec);
  } catch (err) {
    if (!(err instanceof NoSimulatorError)) throw err;
    canRun(false, err.message);
    console.warn(`${suite}: skipped, ${err.message}`);
    return null;
  }
}
