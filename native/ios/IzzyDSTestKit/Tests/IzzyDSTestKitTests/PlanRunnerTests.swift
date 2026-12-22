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
        try IzzyDSPlanRunner.writeReport(of: units, to: path) { unit, _ in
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

    /// XCTest can end the test inside any launch, so the count on disk is written before each one.
    @Test @MainActor func aStoppedUnitSaysTheLaunchItWasIn() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-run-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("report.json").path
        var seen: [UnitReport] = []
        try IzzyDSPlanRunner.writeReport(of: testPlan(units: [testUnit(id: "a")]).units, to: path) { unit, launching in
            for launch in 1...3 {
                launching(launch)
                if let last = try? JSONDecoder().decode(RunReport.self, from: Data(contentsOf: URL(fileURLWithPath: path))).units.last { seen.append(last) }
            }
            return UnitReport(id: unit.id, status: "ran", detail: nil, audits: [], issues: [], snapshot: "compared", launches: 3)
        }
        #expect(seen.map(\.launches) == [1, 2, 3])
        #expect(seen.allSatisfy { $0.status == "error" && $0.detail == "the runner stopped during this unit" })
    }

    /// The count is written while the unit runs, where nothing can be thrown: a write that failed ends the run after it.
    @Test @MainActor func aCountThatCouldNotBeWrittenEndsTheRunAfterItsUnit() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-run-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("report.json").path
        let units = try testPlan(units: [testUnit(id: "a"), testUnit(id: "b", state: "b")]).units
        let done = { (id: String) in UnitReport(id: id, status: "ran", detail: nil, audits: [], issues: [], snapshot: "compared", launches: 1) }
        #expect(throws: (any Error).self) {
            try IzzyDSPlanRunner.writeReport(of: units, to: path) { unit, launching in
                try? FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: dir.path)
                launching(1)
                try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
                return done(unit.id)
            }
        }
        #expect(try JSONDecoder().decode(RunReport.self, from: Data(contentsOf: URL(fileURLWithPath: path))).units == [done("a")])
    }
}
