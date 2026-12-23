// The Windows CI runner's allowance on the tests' time limits. vitest.config.ts adds it to the default limits; a test with
// its own limit of 20 to 60 s takes it through `limit` (no test with a longer one has used more than 0.58 of it). One
// test keeps its 60 s: apply's next steps in codex2-d-handoff.test.ts, whose stall issue #137 wants read, not waited out.
//
// The runner (4 vCPU, so three vitest workers) has spells of up to about a minute in which file I/O and process starts
// run many times slower: over 64 runs (2026-12-02 to 12-23) the factor over a test's usual time reached 17. The rule:
// 1.5 times the largest excess measured on a test of the default limit (a test that usually takes 2 s had run 35.9 s
// when it was stopped, so at least 34 s more), rounded up to the next 10 s. Nothing changes on Linux and macOS.
export const STALL_MS = process.platform === 'win32' ? 60_000 : 0;

/** `ms`, a test's own limit, with the Windows runner's allowance. */
export const limit = (ms: number): number => ms + STALL_MS;

// The limit on one child process a shared test helper starts (child.ts): what a spell can add to it. 0 = none, as on Linux
// and macOS, where no spell has been measured.
export const CHILD_MS = STALL_MS;
