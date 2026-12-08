import Foundation
import XCTest

public enum IzzyDSPlanRunner {
    /// Runs every unit of the plan at `planPath` against the installed app and rewrites the report after each one.
    /// An invalid plan throws (`RunPlanError`, naming the field) before any report is written or app launched.
    @MainActor
    public static func run(planPath: String) throws {
        let plan = try JSONDecoder().decode(RunPlan.self, from: Data(contentsOf: URL(fileURLWithPath: planPath)))
        try validatePlan(plan)
        let record = recordMode(plan.snapshot.record)!  // validatePlan checked it
        var report = RunReport(version: 1, units: [])
        try report.write(to: plan.reportPath)
        let app = XCUIApplication(bundleIdentifier: plan.bundleId)
        for unit in plan.units {
            report.units.append(runUnit(unit, app: app, plan: plan, record: record))
            try report.write(to: plan.reportPath)
        }
    }

    /// How long the runner waits for the app to show the expected canvas.
    static let canvasTimeout: TimeInterval = 15

    @MainActor
    static func runUnit(_ unit: RunUnit, app: XCUIApplication, plan: RunPlan, record: SnapshotRecord) -> UnitReport {
        let types = auditTypes(expectedCanvas: unit.expectedCanvas)
        func failed(_ detail: String, _ issues: [Issue] = [], audits: [String] = []) -> UnitReport {
            UnitReport(id: unit.id, status: "error", detail: detail, audits: audits, issues: issues, snapshot: "skipped")
        }
        // Checked before launch: a unit must open its own state, as its own receipt says.
        if let problem = expectedCanvasProblem(unit) ?? launchArgumentProblem(unit) {
            return failed(problem)
        }
        app.launchArguments = unit.launchArguments
        app.launch()
        defer { app.terminate() }

        let prefix = canvasPrefix(unit.expectedCanvas)
        var presence = canvasPresence(app)
        let deadline = Date().addingTimeInterval(canvasTimeout)
        while !(presence.foreground && presence.matches.count == 1 && presence.matches[0].hasPrefix(prefix)),
              !(presence.foreground && presence.matches.count > 1),
              Date() < deadline {
            Thread.sleep(forTimeInterval: 0.25)
            presence = canvasPresence(app)
        }
        if let problem = canvasPresenceProblem(foreground: presence.foreground, matches: presence.matches) {
            return failed("gallery canvas not usable: \(problem)")
        }
        let got = presence.matches.first
        var issues: [Issue] = []
        switch checkCanvas(expected: unit.expectedCanvas, got: got) {
        case .notApplied(let detail):
            return failed(detail)
        case .applied(let missingFonts):
            issues += fontIssues(missingFonts)
        }

        // Returning true handles the issue, so XCTest records none of them (XCUIApplication.h).
        let audit = runAudit(types: types) { deliver in
            try app.performAccessibilityAudit(for: types) { issue in
                deliver(AuditRecorder.issue(issue))
                return true
            }
        }
        issues += audit.issues
        if let failure = audit.failure { return failed(failure, issues, audits: audit.audits) }

        do {
            issues += targetSizeIssues(elementInfos(try app.snapshot()), minTarget: unit.minTarget)
        } catch {
            return failed("element snapshot failed: \(error.localizedDescription)", issues, audits: audit.audits)
        }

        var snapshot = "skipped"
        if plan.snapshot.compare {
            // The screenshot must still be of this canvas, in front, alone.
            let now = canvasPresence(app)
            if let problem = canvasPresenceProblem(foreground: now.foreground, matches: now.matches) ?? (now.matches == presence.matches ? nil : "the canvas changed to \(now.matches.first ?? "none")") {
                return failed("gallery canvas not usable before the screenshot: \(problem)", issues, audits: audit.audits)
            }
            let canvas = app.descendants(matching: .any).matching(identifier: got!).firstMatch
            let outcome = snapshotStep(canvas, unit: unit, plan: plan, record: record)
            snapshot = outcome.snapshot
            if let issue = outcome.issue { issues.append(issue) }
        }
        return UnitReport(id: unit.id, status: "ran", detail: nil, audits: audit.audits, issues: issues, snapshot: snapshot)
    }

    /// Whether the app is in front, and the identifiers of every element that carries a canvas identifier,
    /// from one snapshot of the app's tree.
    @MainActor
    private static func canvasPresence(_ app: XCUIApplication) -> (foreground: Bool, matches: [String]) {
        let foreground = app.state == .runningForeground
        guard let root = try? app.snapshot() else { return (foreground, []) }
        let matches = elementInfos(root).map(\.identifier).filter { $0.hasPrefix("izzy-ds.canvas") }
        return (foreground, matches)
    }
}
