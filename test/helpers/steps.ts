// Which step of a test stood still (issue #137): a test names each step as it starts it, and a failure, its timeout
// included, writes to the log the step it was in and how long each one before it took.
import { onTestFailed } from 'vitest';

export function stepReport(log: readonly (readonly [string, number])[], now: number): string {
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const last = log.at(-1);
  if (last === undefined) return 'the test failed before its first step';
  const before = log.slice(0, -1).map(([name, at], i) => `${name} ${sec(log[i + 1]![1] - at)}`);
  return `the test failed in the step "${last[0]}", ${sec(now - last[1])} after it started; before it: ${before.join(', ')}`;
}

/** Call at the start of a test; then call the result with each step's name as the step starts. */
export function stepLog(): (name: string) => void {
  const log: [string, number][] = [];
  onTestFailed(() => console.error(stepReport(log, performance.now())));
  return (name) => void log.push([name, performance.now()]);
}
