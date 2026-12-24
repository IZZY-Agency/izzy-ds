// Tests that only a Mac can run, or a volume that treats names as macOS's do. On any other machine they are skipped, and
// so they are on a Mac that lacks what they need. IZZY_DS_REQUIRE_MAC_TESTS=1 (ci.yml's Mac jobs, which are there to run
// them) makes each of those skips a failure, so that a machine that lost, say, its disk images can't stay green.
// test/repo/mac-tests.test.ts holds which job runs which file.
const required = () => process.env.IZZY_DS_REQUIRE_MAC_TESTS === '1';
const refusal = (why: string, cause?: unknown) => new Error(`IZZY_DS_REQUIRE_MAC_TESTS=1, but ${why}`, { cause });

/** Ends a running test that can't go on here: skipped with the reason, or failed with it where it must run. */
export function skipOrFail(ctx: { skip: (note?: string) => never }, why: string, cause?: unknown): never {
  if (required()) throw refusal(why, cause);
  return ctx.skip(why);
}

/** `ready`, for `runIf`; where the tests must run, a false one throws, which fails the file. */
export function canRun(ready: boolean, why: string): boolean {
  if (!ready && required()) throw refusal(why);
  return ready;
}

/** For a test that needs nothing but macOS. */
export const onMac = () => canRun(process.platform === 'darwin', 'this is no Mac');
/** For a test about names that differ only in letter case, or in Unicode form, on a volume where they are one file. */
export const oneName = (same: boolean) => canRun(same, 'this volume tells the two spellings of a name apart');
