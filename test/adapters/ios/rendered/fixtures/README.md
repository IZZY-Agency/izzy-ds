# Test inputs for the iOS rendered stage

Every file here is a test input. Each was recorded from a real tool on Xcode 27.0 (27A266a), on 2026-12-08 unless its line gives another date.

- `simctl-list-devices-available.json`: the output of `xcrun simctl list devices available --json`. The device ids are replaced with `00000000-0000-4000-8000-0000000000NN`. The data and log paths, their sizes and the last-used dates are replaced too. The runtime keys, names, states and the rest are the tool's own.
- `xcresult-summary-failed.json`: the output of `xcrun xcresulttool get test-results summary --compact`, run on the result bundle of a runner run (`IzzyDSRunner`) whose plan the runner refused (`minTarget` 300). The device id is replaced.
- `xcresult-summary-passed.json`: the same command, run on the bundle of a runner run that passed. This is the test kit's own run of its sample app. The device id is replaced.
- `dstokens-test-failed.txt`: part of `xcodebuild test -scheme DSTokens`, run on the example's generated tokens package with one expected byte changed. It holds the lines between the run's start and its summary.
- `xcresult-summary-dstokens-passed.json`: the same command, run on the bundle of `xcodebuild test -scheme DSTokens -resultBundlePath …` on the example's generated tokens package, which passed its 14 Swift Testing tests. The device id is replaced.
- `xcresult-tests-passed.json`: the output of `xcrun xcresulttool get test-results tests --compact`, run on the bundle of a runner run that passed, of the sample app's `passing` state (2026-12-24). The device id is replaced.
- `xcresult-summary-skipped-beside-a-pass.json` and `xcresult-tests-skipped-beside-a-pass.json`: the summary and the test list of one run (2026-12-24) of a copy of the runner whose `testRunPlan` skipped itself after it had written its report, beside a second test that passed. `xcodebuild` exited 0. The device id is replaced.
- `xcresult-tests-in-another-target.json`: the test list of one run (2026-12-25) of a copy of the runner's project with a second UI test target, `TeamUITests`, built from the same `RunPlanUITests.swift`. Its scheme `IzzyDSRunner` tests only that target and leaves out the kit's own. `xcodebuild` exited 0, and the report was written. The device id is replaced.
- `xcresult-tests-repeated.json`: the test list of one run (2026-12-25) of the kit's own runner, of the sample app's `passing` state, with `-test-iterations 2`. `xcodebuild` exited 0, and the bundle's summary says `Passed` with one passed test. The device id is replaced.
