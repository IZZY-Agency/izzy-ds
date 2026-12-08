import Foundation
import SnapshotTesting
import XCTest

public enum CanvasCheck: Equatable, Sendable {
    /// The canvas reports the requested traits; any fonts it lists are missing.
    case applied(missingFonts: [String])
    case notApplied(detail: String)
}

/// The canvas identifier up to and including `fonts=`: what the runner waits for.
public func canvasPrefix(_ expected: String) -> String {
    guard let range = expected.range(of: "|fonts=") else { return expected }
    return String(expected[..<range.upperBound])
}

/// Compares the canvas the app reports with the one the plan expects. Missing fonts are an issue,
/// not a mismatch; any other difference, an unknown state or no canvas at all is a mismatch.
public func checkCanvas(expected: String, got: String?) -> CanvasCheck {
    let prefix = canvasPrefix(expected)
    guard let got, prefix != expected, got.hasPrefix(prefix) else {
        return .notApplied(detail: "gallery config not applied: expected \(expected), got \(got ?? "no canvas within 15 s")")
    }
    let fonts = got.dropFirst(prefix.count)
    if fonts == "ok" { return .applied(missingFonts: []) }
    guard fonts.hasPrefix("missing:") else {
        return .notApplied(detail: "gallery config not applied: expected \(expected), got \(got)")
    }
    return .applied(missingFonts: fonts.dropFirst("missing:".count).split(separator: ",").map(String.init))
}

public func fontIssues(_ missing: [String]) -> [Issue] {
    missing.map { Issue(rule: "ios/font-not-registered", message: "\($0) is not in UIFont.familyNames", element: $0) }
}

public enum RunPlanError: Error, CustomStringConvertible {
    case unsupportedVersion(Int)
    case unknownRecordMode(String)

    public var description: String {
        switch self {
        case .unsupportedVersion(let v): "run plan version \(v) is not supported (expected 1)"
        case .unknownRecordMode(let m): "run plan snapshot.record '\(m)' is not never, missing or all"
        }
    }
}

public enum IzzyDSPlanRunner {
    /// Runs every unit of the plan at `planPath` against the installed app and rewrites the report after each one.
    @MainActor
    public static func run(planPath: String) throws {
        let plan = try JSONDecoder().decode(RunPlan.self, from: Data(contentsOf: URL(fileURLWithPath: planPath)))
        guard plan.version == 1 else { throw RunPlanError.unsupportedVersion(plan.version) }
        guard let record = recordMode(plan.snapshot.record) else { throw RunPlanError.unknownRecordMode(plan.snapshot.record) }
        var report = RunReport(version: 1, units: [])
        try report.write(to: plan.reportPath)
        let app = XCUIApplication(bundleIdentifier: plan.bundleId)
        for unit in plan.units {
            report.units.append(runUnit(unit, app: app, settings: plan.snapshot, record: record))
            try report.write(to: plan.reportPath)
        }
    }

    @MainActor
    static func runUnit(_ unit: RunUnit, app: XCUIApplication, settings: SnapshotSettings, record: SnapshotTestingConfiguration.Record) -> UnitReport {
        let types = auditTypes(expectedCanvas: unit.expectedCanvas)
        func failed(_ detail: String, _ issues: [Issue] = [], audited: Bool = false) -> UnitReport {
            UnitReport(id: unit.id, status: "error", detail: detail, audits: audited ? auditNames(types) : [], issues: issues, snapshot: "skipped")
        }
        app.launchArguments = unit.launchArguments
        app.launch()
        defer { app.terminate() }

        let canvas = canvasQuery(app, prefix: canvasPrefix(unit.expectedCanvas)).firstMatch
        let got: String?
        if canvas.waitForExistence(timeout: 15) {
            got = canvas.identifier
        } else {
            let any = canvasQuery(app, prefix: "izzy-ds.canvas").firstMatch
            got = any.exists ? any.identifier : nil
        }
        var issues: [Issue] = []
        switch checkCanvas(expected: unit.expectedCanvas, got: got) {
        case .notApplied(let detail):
            return failed(detail)
        case .applied(let missingFonts):
            issues += fontIssues(missingFonts)
        }

        let recorder = AuditRecorder()
        do {
            // Returning true handles the issue, so XCTest records none of them (WWDC23 10035).
            try app.performAccessibilityAudit(for: types) { issue in
                recorder.add(issue)
                return true
            }
        } catch {
            return failed("accessibility audit failed: \(error.localizedDescription)", issues)
        }
        issues += recorder.issues

        do {
            issues += targetSizeIssues(elementInfos(try app.snapshot()), minTarget: unit.minTarget)
        } catch {
            return failed("element snapshot failed: \(error.localizedDescription)", issues, audited: true)
        }

        var snapshot = "skipped"
        if settings.compare {
            let outcome = snapshotStep(canvas, unit: unit, settings: settings, record: record)
            snapshot = outcome.snapshot
            if let issue = outcome.issue { issues.append(issue) }
        }
        return UnitReport(id: unit.id, status: "ran", detail: nil, audits: auditNames(types), issues: issues, snapshot: snapshot)
    }

    @MainActor
    private static func canvasQuery(_ app: XCUIApplication, prefix: String) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }
}
