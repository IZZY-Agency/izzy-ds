// The time limits of the tests. A limit is a guard against a hang, not a measure of speed, so every one leaves room for a
// machine that stalls: STALL_MS is in the default limits (vitest.config.ts takes TEST_MS and HOOK_MS from here), and a test
// that needs longer than most takes it through `limit`. test/repo/own-limits.test.ts holds that none sets one shorter than
// STALL_MS. One test keeps its 60 s: apply's next steps in codex2-d-handoff.test.ts, whose stall issue #137 wants read, not
// waited out.
//
// How much was measured on Windows' CI runner (4 vCPU, so three vitest workers), which has spells of up to about a minute
// in which file I/O and process starts run many times slower: over 64 runs (2026-12-02 to 12-23) the factor over a test's
// usual time reached 17. The rule: 1.5 times the largest excess measured on a test of the default limit (a test that
// usually takes 2 s had run 35.9 s when it was stopped, so at least 34 s more), rounded up to the next 10 s.
//
// Linux and macOS stall too (issue #290): a test of 0.25 s was stopped at 5 s on GitHub's Linux runner, and on a Mac busy
// with other test runs the same file-system calls took five times as long. That is less than on Windows, but a stopped test
// says only how long it had run at least, and a longer limit costs nothing until a test hangs: one allowance for all.
export const STALL_MS = 60_000;

/** `ms`, a test's own limit, with the allowance. */
export const limit = (ms: number): number => ms + STALL_MS;

// Vitest's own defaults (5 s for a test, 10 s for a hook) with the allowance.
export const TEST_MS = limit(5_000);
export const HOOK_MS = limit(10_000);

// The limit on one child process a shared test helper starts (child.ts): what a spell can add to it. 0 = none, as on Linux
// and macOS, where no child was seen to stand still.
export const CHILD_MS = process.platform === 'win32' ? STALL_MS : 0;
