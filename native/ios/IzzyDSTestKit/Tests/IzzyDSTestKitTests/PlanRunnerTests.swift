import Foundation
import Testing
@testable import IzzyDSUITestKit

// test input: three made-up units, and a report in a fresh temporary directory.
@Suite struct PlanRunnerReport {
    // U13: a launch failure halts the XCTest test (XCUIApplication.h), so what is on disk while a unit runs
    // is what a halted run leaves behind.
    @Test @MainActor func theReportNamesTheUnitThatIsRunning() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-run-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("report.json").path
        let units = try testPlan(units: [testUnit(id: "a"), testUnit(id: "b", state: "b"), testUnit(id: "c", state: "c")]).units
        func onDisk() throws -> RunReport { try JSONDecoder().decode(RunReport.self, from: Data(contentsOf: URL(fileURLWithPath: path))) }
        func result(_ unit: RunUnit) -> UnitReport {
            UnitReport(id: unit.id, status: "ran", detail: nil, audits: ["contrast"], issues: [], snapshot: "compared", launches: 1)
        }
        var seen: [[UnitReport]] = []
        try IzzyDSPlanRunner.writeReport(of: units, to: path) { unit in
            seen.append((try? onDisk().units) ?? [])
            return result(unit)
        }
        func stopped(_ id: String) -> UnitReport {
            UnitReport(id: id, status: "error", detail: "the runner stopped during this unit", audits: [], issues: [], snapshot: "skipped", launches: 0)
        }
        // The finished units, then the running one as stopped; the units after it are absent.
        #expect(seen == [[stopped("a")], [result(units[0]), stopped("b")], [result(units[0]), result(units[1]), stopped("c")]])
        #expect(try onDisk().units == units.map(result))
    }
}
