// Cost measures for the timing tests (PR #16 round 15, row 7). A cost bound is CPU time: what the work itself took on
// this thread (or in a child, which measures its own), never the time other processes held the core, which on a loaded
// machine or a shared CI runner stretches wall time by any amount. A wall-time assertion is kept only as a hang guard,
// at five times CI's wall median or more. Each measure is logged, so CI's own numbers, and so the margin, can be read
// off a green run.
//
// How each bound was set (2026-11-13): first from this Mac's median of three runs of the test file, each measure the
// least of three after a warm run, times 2.6 for CI (the highest of four CI runs' median CI/Mac ratio of the scaling
// families' thread CPU), about twice that; then from CI's own cost lines (PR #16 round 15, row 14): every bound is at
// least 2.5 times the most any of the four CI jobs measured in run 43504684526 (67a5bfa), rounded up to a multiple of 10,
// and one already over that stays. Never under 20 ms, the scaling families' floor, below which a measure is mostly
// noise (a GC pause, a timer tick) while the quadratic costs these tests guard against take seconds. A test whose
// measure runs in this process has no wall assertion: its timeout is the hang guard.

/** This thread's CPU time so far, in ms (user and system). */
export function threadCpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/** One measured run: its result, this thread's CPU ms and the wall ms it took. */
export async function measured<T>(run: () => T | Promise<T>): Promise<{ value: T; cpu: number; wall: number }> {
  const [cpu, wall] = [threadCpuMs(), performance.now()];
  const value = await run();
  return { value, cpu: threadCpuMs() - cpu, wall: performance.now() - wall };
}

/**
 * The least CPU ms (and least wall ms) of `runs` runs of `run`, after `warm` warm-up runs that leave out the first run's
 * compiling and loading, with the last run's result. The least of several leaves out a run the machine slowed.
 */
export async function leastOf<T>(run: () => T | Promise<T>, runs = 3, warm = 1): Promise<{ value: T; cpu: number; wall: number; cpus: number[] }> {
  for (let i = 0; i < warm; i++) await run();
  const all: { value: T; cpu: number; wall: number }[] = [];
  for (let i = 0; i < runs; i++) all.push(await measured(run));
  const cpus = all.map((m) => m.cpu);
  return { value: all[all.length - 1]!.value, cpu: Math.min(...cpus), wall: Math.min(...all.map((m) => m.wall)), cpus };
}

/** Logs a timing test's measures (its numbers: CPU and wall ms, rounded to 0.1), with its name, as one JSON line. */
export function logCost(name: string, measures: object): void {
  const round = (n: number) => Math.round(n * 10) / 10;
  const shown: Record<string, number | number[]> = {};
  for (const [k, v] of Object.entries(measures)) {
    if (k === 'value') continue; // a measured run's result
    if (typeof v === 'number') shown[k] = round(v);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'number')) shown[k] = v.map(round);
  }
  console.log(JSON.stringify({ cost: name, ...shown }));
}
