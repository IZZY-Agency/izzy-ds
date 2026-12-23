import IzzyDSUITestKit
import XCTest

final class RunPlanUITests: XCTestCase {
    /// Runs the plan named by `IZZY_DS_RUN_PLAN`. xcodebuild passes `TEST_RUNNER_IZZY_DS_RUN_PLAN`
    /// to the test runner with its prefix stripped (`man xcodebuild`).
    @MainActor
    func testRunPlan() throws {
        guard let path = ProcessInfo.processInfo.environment["IZZY_DS_RUN_PLAN"], !path.isEmpty else {
            XCTFail("IZZY_DS_RUN_PLAN is not set: run xcodebuild with TEST_RUNNER_IZZY_DS_RUN_PLAN=<path to plan.json>")
            return
        }
        try IzzyDSPlanRunner.run(planPath: path)
    }
}
