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
        let app = XCUIApplication(bundleIdentifier: plan.bundleId)
        try writeReport(of: plan.units, to: plan.reportPath) { runUnit($0, app: app, plan: plan, record: record, launching: $1) }
    }

    /// Runs the units in order, rewriting the report as they go. Before a unit enters XCTest the report names it
    /// as stopped, and its result replaces that: a failure that halts the test (a failed `launch()`) leaves a
    /// report that says which unit it was, and which of its launches: `running` calls its second argument with the
    /// launch's number before each one. The units after it are absent.
    @MainActor
    static func writeReport(of units: [RunUnit], to path: String, running: (RunUnit, _ launching: (Int) -> Void) -> UnitReport) throws {
        var report = RunReport(version: 1, units: [])
        try report.write(to: path)
        for unit in units {
            let stopped = { UnitReport(id: unit.id, status: "error", detail: "the runner stopped during this unit",
                                       audits: [], issues: [], snapshot: "skipped", launches: $0) }
            let index = report.units.count
            report.units.append(stopped(0))
            try report.write(to: path)
            var unwritten: (any Error)?
            let result = running(unit) { launch in
                report.units[index] = stopped(launch)
                do { try report.write(to: path) } catch { unwritten = unwritten ?? error }
            }
            report.units[index] = result
            try report.write(to: path)
            if let unwritten { throw unwritten }
        }
    }

    @MainActor
    static func runUnit(
        _ unit: RunUnit, app: XCUIApplication, plan: RunPlan, record: SnapshotRecord, launching: (Int) -> Void
    ) -> UnitReport {
        let types = auditTypes(expectedCanvas: unit.expectedCanvas)
        func failed(_ detail: String, _ issues: [Issue] = [], audits: [String] = [], launches: Int = 1, notes: [String] = []) -> UnitReport {
            UnitReport(id: unit.id, status: "error", detail: detail, audits: audits, issues: issues, snapshot: "skipped", launches: launches, notes: notes)
        }
        // Checked before launch: a unit must open its own state, as its own receipt says.
        if let problem = expectedCanvasProblem(unit) ?? launchArgumentProblem(unit) {
            return failed(problem, launches: 0)
        }
        defer { app.terminate() }
        var launches = 0
        func launchNext() -> CanvasArrival {
            launches += 1
            launching(launches)
            return launch(unit, app: app)
        }
        let got: String
        switch launchNext() {
        case .shown(let identifier): got = identifier
        case .unusable(let detail): return failed(detail)
        }
        var issues: [Issue] = []
        switch checkCanvas(expected: unit.expectedCanvas, got: got) {
        case .notApplied(let detail):
            return failed(detail)
        case .applied(let missingFonts):
            issues += fontIssues(missingFonts)
        }

        let audit = auditStep(types: types) { call, collect in
            // Returning true handles the issue, so XCTest records none of them (XCUIApplication.h).
            try app.performAccessibilityAudit(for: call) { issue in
                collect(issue)
                return true
            }
        } tree: {
            (try? app.snapshot()).map(elementInfos) ?? []
        } judge: { (issue: XCUIAccessibilityAuditIssue, infos: [ElementInfo]) in
            // An issue's element still resolves after its audit call has returned (measured on iOS 27.0).
            reportsAuditIssue(
                issue.auditType, elementEnabled: AuditRecorder.isEnabled(issue.element),
                elementType: AuditRecorder.elementType(issue.element),
                elementInSystemBar: AuditRecorder.isInSystemBar(issue.element, in: infos)
            ) ? AuditRecorder.issue(issue) : nil
        }
        issues += audit.issues
        if let failure = audit.failure { return failed(failure, issues, audits: audit.audits) }

        var notes: [String] = []
        do {
            issues += targetSizeIssues(
                elementInfos(try app.snapshot()), minTarget: unit.minTarget,
                isHittable: { isHittable($0, app: app) }, note: { notes.append($0) }
            )
        } catch {
            return failed("element snapshot failed: \(error.localizedDescription)", issues, audits: audit.audits)
        }

        var outcome: SnapshotOutcome?
        if plan.snapshot.compare {
            let first: UIImage, bars: [CGRect]
            switch screenshot(of: got, app: app) {
            case .image(let image, let frames): (first, bars) = (image, frames)
            case .unusable(let detail): return failed(detail, issues, audits: audit.audits, notes: notes)
            }
            // The audits judged the first launch; a further one only draws the same canvas again.
            outcome = snapshotStep(first, bars: bars, unit: unit, plan: plan, record: record, unitIsClean: issues.isEmpty) {
                app.terminate()
                switch launchNext() {
                case .shown: return screenshot(of: got, app: app)
                case .unusable(let detail): return .unusable(detail)
                }
            }
        }
        return unitReport(id: unit.id, audits: audit.audits, issues: issues, notes: notes, snapshot: outcome)
    }

    /// Whether `container` can be hit: a snapshot does not say, so the live element is asked. It is the one element that
    /// carries the container's identifier at its frame; with none, or several, the answer is no.
    @MainActor
    private static func isHittable(_ container: MarkedContainer, app: XCUIApplication) -> Bool {
        let live = app.descendants(matching: .any).matching(identifier: container.identifier).allElementsBoundByIndex
            .filter { (try? $0.snapshot())?.frame == container.frame }
        return live.count == 1 && live[0].isHittable
    }

    /// Launches the app at the unit's state and waits for its canvas.
    @MainActor
    private static func launch(_ unit: RunUnit, app: XCUIApplication) -> CanvasArrival {
        app.launchArguments = unit.launchArguments
        app.launch()
        return awaitCanvas(expected: unit.expectedCanvas, probe: { canvasPresence(app).presence })
    }

    /// The screenshot of the canvas `identifier`, which must still be there, in front, alone.
    @MainActor
    private static func screenshot(of identifier: String, app: XCUIApplication) -> LaunchedImage {
        // One read of the tree says that the canvas is there and where the bars are in the picture taken next.
        let (now, infos) = canvasPresence(app)
        if let problem = canvasPresenceProblem(foreground: now.foreground, matches: now.matches)
            ?? (now.matches.first == identifier ? nil : "the canvas changed to \(now.matches.first ?? "none")") {
            return .unusable("gallery canvas not usable before the screenshot: \(problem)")
        }
        let image = app.descendants(matching: .any).matching(identifier: identifier).firstMatch.screenshot().image
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        return .image(image, bars: barFrames(in: infos, canvas: identifier, pixels: pixels, scale: image.scale))
    }

    /// Whether the app is in front, and the identifiers of every element that carries a canvas identifier,
    /// from one snapshot of the app's tree, which it returns too (empty when it can't be read).
    @MainActor
    private static func canvasPresence(_ app: XCUIApplication) -> (presence: CanvasPresence, infos: [ElementInfo]) {
        let foreground = app.state == .runningForeground
        guard let root = try? app.snapshot() else { return (CanvasPresence(foreground: foreground, matches: []), []) }
        let infos = elementInfos(root)
        let matches = infos.map(\.identifier).filter { $0.hasPrefix("izzy-ds.canvas") }
        return (CanvasPresence(foreground: foreground, matches: matches), infos)
    }
}
