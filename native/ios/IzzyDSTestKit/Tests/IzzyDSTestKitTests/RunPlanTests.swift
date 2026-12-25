import Foundation
import Testing
import XCTest
@testable import IzzyDSUITestKit

// test input: Fixtures/run-plan.json and Fixtures/run-report.json are the byte contract with the TypeScript side (Task 8).
private func fixture(_ name: String) throws -> Data {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
    return try Data(contentsOf: url)
}

@Suite struct RunPlanCoding {
    @Test func decodesTheRunPlanFixture() throws {
        let plan = try JSONDecoder().decode(RunPlan.self, from: fixture("run-plan"))
        #expect(plan.version == 1)
        #expect(plan.bundleId == "agency.izzy.izzy-ds.test-input")
        #expect(plan.reportPath == "/test-input/run/report.json")
        #expect(plan.snapshot.directory == "/test-input/snapshots")
        #expect(plan.snapshot.compare == true)
        #expect(plan.snapshot.record == "never")
        #expect(plan.snapshot.precision == 1)
        #expect(plan.snapshot.perceptualPrecision == Float(0.98))
        #expect(plan.units.count == 1)
        let unit = try #require(plan.units.first)
        #expect(unit.id == "ios:rendered:Button/disabled@izzy,dark,rtl,largest,pseudo-rtl")
        #expect(unit.component == "Button")
        #expect(unit.state == "disabled")
        #expect(unit.configKey == "izzy,dark,rtl,largest,pseudo-rtl")
        #expect(unit.launchArguments == [
            "-izzy-ds-gallery", "Button/disabled", "-izzy-ds-style", "dark", "-izzy-ds-contrast", "normal",
            "-izzy-ds-text-size", "largest", "-izzy-ds-direction", "rtl", "-NSShowNonLocalizedStrings", "YES", "-AppleLanguages", "(en)",
            "-AppleLocale", "en", "-NSForceRightToLeftWritingDirection", "YES", "-AppleTextDirection", "YES",
        ])
        #expect(unit.expectedCanvas == "izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=ok")
        #expect(unit.minTarget == 44)
    }

    @Test func encodesASampleReportToTheRunReportFixture() throws {
        let report = RunReport(version: 1, units: [
            UnitReport(
                id: "ios:rendered:Button/default@izzy,light,ltr,default,en",
                status: "ran",
                detail: nil,
                audits: auditNames(.all),
                issues: [
                    IzzyDSUITestKit.Issue(rule: "ios/target-size", message: "40×40 pt is under 44×44 pt", element: "ds.control.chip", elementNumber: 1),
                    IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input: audit message", element: "button:test input", identifier: "", identifierCount: 0, lookalikeCount: 0, elementNumber: 2),
                    IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input: audit message", element: "test-input.link", identifier: "test-input.link", identifierCount: 1, lookalikeCount: 0, elementNumber: 1),
                    IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input: audit message", element: "test-input.unread", identifier: "test-input.unread", identifierCount: 0, lookalikeCount: 0, elementNumber: 0, treeUnread: true),
                ],
                snapshot: "compared",
                launches: 1,
                notes: ["test input: a note"]
            ),
            UnitReport(
                id: "ios:rendered:Button/disabled@izzy,dark,rtl,largest,pseudo-rtl",
                status: "error",
                detail: "gallery config not applied: expected izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=ok, got izzy-ds.canvas|unknown-state",
                audits: [],
                issues: [],
                snapshot: "skipped",
                launches: 1
            ),
        ])
        let encoded = try report.jsonData()
        #expect(String(decoding: encoded, as: UTF8.self) == String(decoding: try fixture("run-report"), as: UTF8.self))
        #expect(encoded == (try fixture("run-report")))
    }

    @Test func writesTheReportAtomicallyAndReplacesTheOldOne() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-report-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("run/report.json").path
        let first = RunReport(version: 1, units: [UnitReport(id: "a", status: "ran", detail: nil, audits: [], issues: [], snapshot: "skipped", launches: 1)])
        try first.write(to: path)
        var second = first
        second.units.append(UnitReport(id: "b", status: "error", detail: "test input", audits: [], issues: [], snapshot: "skipped", launches: 1))
        try second.write(to: path)
        let replacedInode = try inode(path)
        try second.write(to: path)
        // T16: an atomic write replaces the file (a new inode); an in-place write would keep the old one
        #expect(try inode(path) != replacedInode)
        let back = try JSONDecoder().decode(RunReport.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        #expect(back.units.map(\.id) == ["a", "b"])
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("run").path)
        #expect(leftovers == ["report.json"])
    }
}

private func inode(_ path: String) throws -> UInt64 {
    let attributes = try FileManager.default.attributesOfItem(atPath: path)
    return try #require((attributes[.systemFileNumber] as? NSNumber)?.uint64Value)
}
