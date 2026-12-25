import Foundation
import Testing
@testable import IzzyDSUITestKit
import XCTest

// test input: run plans built here are test inputs; every value is made up for the test.
func testUnit(
    id: String = "ios:rendered:Button/default@izzy,light,ltr,default,en",
    component: String = "Button",
    state: String = "default",
    configKey: String = "izzy,light,ltr,default,en",
    launchArguments: [String]? = nil,
    expectedCanvas: String? = nil,
    minTarget: Double = 44
) -> [String: Any] {
    [
        "id": id,
        "component": component,
        "state": state,
        "configKey": configKey,
        "launchArguments": launchArguments ?? ["-izzy-ds-gallery", "\(component)/\(state)", "-izzy-ds-direction", "ltr"],
        "expectedCanvas": expectedCanvas
            ?? "izzy-ds.canvas|state=\(component)/\(state)|scheme=light|contrast=standard|size=large|dir=ltr|fonts=ok",
        "minTarget": minTarget,
    ]
}

func testPlan(
    version: Int = 1,
    bundleId: String = "agency.izzy.izzy-ds.test-input",
    reportPath: String = "/test-input/run/report.json",
    directory: String = "/test-input/snapshots",
    record: String = "never",
    precision: Double = 1,
    perceptualPrecision: Double = 0.98,
    units: [[String: Any]] = [testUnit()]
) throws -> RunPlan {
    let json: [String: Any] = [
        "version": version,
        "bundleId": bundleId,
        "reportPath": reportPath,
        "snapshot": [
            "directory": directory, "compare": true, "record": record,
            "precision": precision, "perceptualPrecision": perceptualPrecision,
        ],
        "units": units,
    ]
    return try JSONDecoder().decode(RunPlan.self, from: JSONSerialization.data(withJSONObject: json))
}

private func problem(_ plan: RunPlan) -> String? {
    do {
        try validatePlan(plan)
        return nil
    } catch {
        return "\(error)"
    }
}

@Suite struct PlanValidation {
    @Test func acceptsAWellFormedPlan() throws {
        #expect(problem(try testPlan()) == nil)
        #expect(problem(try testPlan(units: [testUnit(), testUnit(id: "b", state: "disabled")])) == nil)
    }

    @Test func namesTheVersionAndRecordFields() throws {
        #expect(problem(try testPlan(version: 2)) == "run plan version: 2 is not supported (expected 1)")
        #expect(problem(try testPlan(record: "failed")) == "run plan snapshot.record: 'failed' is not never, missing or all")
    }

    // U06
    @Test func rejectsAnEmptyBundleId() throws {
        for bundleId in ["", "   ", "\n\t"] {
            #expect(problem(try testPlan(bundleId: bundleId)) == "run plan bundleId: is empty", "\(bundleId.debugDescription)")
        }
    }

    // U01: the references, the failed-snapshot files (beside the report) and the report itself are all written
    // or removed by the runner, so none of them may be another's file.
    @Test func rejectsASnapshotDirectoryThatIsTheFailedSnapshotsFolder() throws {
        for directory in [
            "/test-input/run/failed-snapshots",
            "/test-input/run/Failed-Snapshots/",
            "/test-input/other/../run/./failed-snapshots",
        ] {
            let text = problem(try testPlan(directory: directory, record: "never"))
            #expect(text?.hasPrefix("run plan snapshot.directory: units[0]'s reference ") == true, "\(directory): \(text ?? "accepted")")
            #expect(text?.contains("is also its failed-snapshot file") == true, "\(directory)")
        }
        // A folder inside it is another file, and so is one beside the report.
        #expect(problem(try testPlan(directory: "/test-input/run/failed-snapshots/kept")) == nil)
        #expect(problem(try testPlan(directory: "/test-input/run/snapshots")) == nil)
    }

    @Test func rejectsAReportThatIsASnapshotFile() throws {
        let name = "Button/default.izzy,light,ltr,default,en.png"
        #expect(problem(try testPlan(reportPath: "/test-input/snapshots/\(name.uppercased())"))?
            .hasPrefix("run plan reportPath: it is units[0]'s reference ") == true)
        // The failed-snapshot files sit beside the report, so this report is one of them only by its own name.
        #expect(problem(try testPlan(reportPath: "/test-input/run/failed-snapshots/\(name)")) == nil)
        let units = [testUnit(), testUnit(id: "b", component: "failed-snapshots", state: "x")]
        #expect(problem(try testPlan(reportPath: "/test-input/snapshots/failed-snapshots/x.izzy,light,ltr,default,en.png", units: units))?
            .hasPrefix("run plan reportPath: it is units[1]'s reference ") == true)
    }

    // T09
    @Test func rejectsADuplicateUnitId() throws {
        let plan = try testPlan(units: [testUnit(id: "x"), testUnit(id: "x", state: "disabled")])
        #expect(problem(plan) == "run plan units[1].id: 'x' is also units[0].id")
    }

    @Test func rejectsEmptyNames() throws {
        #expect(problem(try testPlan(units: [testUnit(id: "")])) == "run plan units[0].id: is empty")
        #expect(problem(try testPlan(units: [testUnit(state: "")])) == "run plan units[0].state: is empty")
    }

    // T14
    @Test func rejectsAMinTargetOutsideTheSupportedRange() throws {
        #expect(problem(try testPlan(units: [testUnit(minTarget: 1e20)])) == "run plan units[0].minTarget: 1e+20 is outside 44...200 pt")
        #expect(problem(try testPlan(units: [testUnit(minTarget: -1)])) == "run plan units[0].minTarget: -1.0 is outside 44...200 pt")
        #expect(problem(try testPlan(units: [testUnit(minTarget: 43.9)])) == "run plan units[0].minTarget: 43.9 is outside 44...200 pt")
        #expect(problem(try testPlan(units: [testUnit(minTarget: 200)])) == nil)
    }

    @Test func rejectsPrecisionsOutsideZeroToOne() throws {
        #expect(problem(try testPlan(precision: 1.5)) == "run plan snapshot.precision: 1.5 is outside 0...1")
        #expect(problem(try testPlan(perceptualPrecision: -0.1)) == "run plan snapshot.perceptualPrecision: -0.1 is outside 0...1")
    }

    @Test func requiresAbsolutePaths() throws {
        #expect(problem(try testPlan(directory: "snapshots")) == "run plan snapshot.directory: 'snapshots' is not an absolute path")
        #expect(problem(try testPlan(reportPath: "report.json")) == "run plan reportPath: 'report.json' is not an absolute path")
    }

    // T02: two states that the library's sanitiser would map to one file
    @Test func keepsStatesThatSanitiseAlikeApart() throws {
        let plan = try testPlan(units: [testUnit(id: "a", state: "focus-visible"), testUnit(id: "b", state: "focus--visible")])
        #expect(problem(plan) == nil)
        let paths = plan.units.map { snapshotPath(directory: plan.snapshot.directory, unit: $0) }
        #expect(paths == [
            "/test-input/snapshots/Button/focus-visible.izzy,light,ltr,default,en.png",
            "/test-input/snapshots/Button/focus--visible.izzy,light,ltr,default,en.png",
        ])
    }

    // T02: the default macOS volume ignores case, so two names that differ only in case are one file
    @Test func rejectsTwoUnitsThatShareOneFile() throws {
        let plan = try testPlan(units: [testUnit(id: "a", component: "TextField"), testUnit(id: "b", component: "Textfield")])
        #expect(problem(plan) == "run plan units[1]: its snapshot file /test-input/snapshots/Textfield/default.izzy,light,ltr,default,en.png is units[0]'s (names that differ only in case share a file)")
    }

    // T10
    @Test func keepsEverySnapshotUnderTheDirectory() throws {
        let plan = try testPlan(units: [testUnit(component: "..", state: "../../etc")])
        #expect(problem(plan) == nil)
        #expect(snapshotPath(directory: plan.snapshot.directory, unit: plan.units[0])
            == "/test-input/snapshots/%2E%2E/%2E%2E%2F%2E%2E%2Fetc.izzy,light,ltr,default,en.png")
    }
}

// The shared fixture: Task 8 computes the same paths in TypeScript.
@Suite struct SnapshotPathRule {
    struct Example: Decodable {
        let component: String
        let state: String
        let configKey: String
        let path: String?
    }

    struct Fixture: Decodable {
        let examples: [Example]
        let sameFile: [Example]
    }

    private func fixture() throws -> Fixture {
        let url = try #require(Bundle.module.url(forResource: "snapshot-paths", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    @Test func matchesTheSharedFixture() throws {
        let examples = try fixture().examples
        #expect(examples.count >= 3)
        for example in examples {
            #expect(snapshotRelativePath(component: example.component, state: example.state, configKey: example.configKey) == example.path)
        }
    }

    @Test func theSameFilePairIsAPlanError() throws {
        let pair = try fixture().sameFile
        #expect(pair.count == 2)
        let plan = try testPlan(units: pair.enumerated().map { testUnit(id: "u\($0.offset)", component: $0.element.component, state: $0.element.state, configKey: $0.element.configKey) })
        #expect(problem(plan)?.contains("is units[0]'s") == true)
    }

    // `.` and `..` can never be a whole part: the dot is always encoded
    @Test func noPartIsADotOrTwoDots() {
        #expect(snapshotPathComponent(".") == "%2E")
        #expect(snapshotPathComponent("..") == "%2E%2E")
        #expect(snapshotRelativePath(component: "..", state: ".", configKey: "..") == "%2E%2E/%2E.%2E%2E.png")
    }

    @Test func keepsOrdinaryNamesAndEncodesTheRest() {
        #expect(snapshotPathComponent("Button") == "Button")
        #expect(snapshotPathComponent("izzy,dark,rtl,largest,pseudo-rtl") == "izzy,dark,rtl,largest,pseudo-rtl")
        #expect(snapshotPathComponent("a.b/c%d e") == "a%2Eb%2Fc%25d%20e")
        #expect(snapshotPathComponent("é") == "%C3%A9")
    }
}

@Suite struct CanvasReceipt {
    let unit = try! testPlan().units[0]

    // T07
    @Test func validatesTheExpectedIdentifierWhole() throws {
        #expect(expectedCanvasProblem(unit) == nil)
        let typo = try testPlan(units: [testUnit(expectedCanvas: "izzy-ds.canvas|state=Button/default|scheme=light|contrast=standard|size=large|dir=ltr|fonts=typo")]).units[0]
        #expect(expectedCanvasProblem(typo) == "expectedCanvas is malformed: fonts must be 'fonts=ok'")
        let size = try testPlan(units: [testUnit(expectedCanvas: "izzy-ds.canvas|state=Button/default|scheme=light|contrast=standard|size=huge|dir=ltr|fonts=ok")]).units[0]
        #expect(expectedCanvasProblem(size) == "expectedCanvas is malformed: size 'huge' is not large or accessibility5")
        let short = try testPlan(units: [testUnit(expectedCanvas: "izzy-ds.canvas|scheme=light|contrast=standard|size=large|dir=ltr|fonts=ok")]).units[0]
        #expect(expectedCanvasProblem(short) == "expectedCanvas is malformed: expected 7 '|'-separated fields, got 6")
        // T05: the receipt names the state, and it must be the unit's
        let other = try testPlan(units: [testUnit(expectedCanvas: "izzy-ds.canvas|state=Button/pressed|scheme=light|contrast=standard|size=large|dir=ltr|fonts=ok")]).units[0]
        #expect(expectedCanvasProblem(other) == "expectedCanvas is malformed: state 'Button/pressed' is not the unit's 'Button/default'")
    }

    // T07
    @Test func needsANamedFamilyAfterFontsMissing() {
        let expected = unit.expectedCanvas
        let prefix = String(expected.dropLast("ok".count))
        #expect(checkCanvas(expected: expected, got: expected) == .applied(missingFonts: []))
        #expect(checkCanvas(expected: expected, got: prefix + "missing:Test Sans A,Test Sans B") == .applied(missingFonts: ["Test Sans A", "Test Sans B"]))
        #expect(checkCanvas(expected: expected, got: prefix + "missing:") == .notApplied(detail: "gallery config not applied: expected \(expected), got \(prefix)missing: (a missing-fonts list with an empty family name)"))
        #expect(checkCanvas(expected: expected, got: prefix + "missing:A,,B") == .notApplied(detail: "gallery config not applied: expected \(expected), got \(prefix)missing:A,,B (a missing-fonts list with an empty family name)"))
        #expect(checkCanvas(expected: expected, got: prefix + "oops") == .notApplied(detail: "gallery config not applied: expected \(expected), got \(prefix)oops"))
    }

    // T05
    @Test func needsExactlyOneGalleryArgumentNamingTheUnitsState() throws {
        #expect(launchArgumentProblem(unit) == nil)
        let wrong = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-gallery", "Button/pressed"])]).units[0]
        #expect(launchArgumentProblem(wrong) == "launch arguments open Button/pressed, not the unit's Button/default")
        let twice = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-gallery", "Button/default", "-izzy-ds-gallery", "Button/default"])]).units[0]
        #expect(launchArgumentProblem(twice) == "launch arguments hold -izzy-ds-gallery 2 times (expected once)")
        let none = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-style", "dark"])]).units[0]
        #expect(launchArgumentProblem(none) == "launch arguments hold -izzy-ds-gallery 0 times (expected once)")
        // the direction argument agrees with the expected canvas's dir
        let rtl = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-gallery", "Button/default", "-izzy-ds-direction", "rtl"])]).units[0]
        #expect(launchArgumentProblem(rtl) == "launch arguments ask for -izzy-ds-direction rtl, but expectedCanvas has dir=ltr")
        let noDirection = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-gallery", "Button/default"])]).units[0]
        #expect(launchArgumentProblem(noDirection) == "launch arguments hold -izzy-ds-direction 0 times (expected once)")
        let dangling = try testPlan(units: [testUnit(launchArguments: ["-izzy-ds-gallery"])]).units[0]
        #expect(launchArgumentProblem(dangling) == "launch arguments end after -izzy-ds-gallery with no value")
    }

    // T06
    @Test func needsTheAppInFrontAndOneCanvas() {
        let id = unit.expectedCanvas
        #expect(canvasPresenceProblem(foreground: true, matches: [id]) == nil)
        #expect(canvasPresenceProblem(foreground: false, matches: [id]) == "the app is not in the foreground")
        #expect(canvasPresenceProblem(foreground: true, matches: [id, id]) == "2 elements carry a canvas identifier (expected one)")
        #expect(canvasPresenceProblem(foreground: true, matches: []) == nil)
    }
}

@MainActor
@Suite struct AuditOutcomes {
    /// The tree an issue is judged against is read in its own audit call, after that call returned: one read per call,
    /// never kept from the call before.
    @Test @MainActor func eachAuditCallIsJudgedAgainstATreeReadAfterIt() {
        var log: [String] = [], reads = 0
        let outcome = auditStep(types: .all) { (call, collect: @escaping (String) -> Void) in
            let name = call == .contrast ? "contrast" : "rest"
            log.append("\(name) starts")
            collect("\(name) 1")
            collect("\(name) 2")
            log.append("\(name) returned")
        } tree: {
            reads += 1
            log.append("tree \(reads)")
            return reads
        } judge: { (raised: String, before: Int, after: Int) in
            log.append("\(raised) in trees \(before) and \(after)")
            return raised.hasSuffix("1") ? IzzyDSUITestKit.Issue(rule: "ios/a11y-trait", message: raised, element: "tree \(after)") : nil
        }
        #expect(log == [
            "tree 1", "contrast starts", "contrast returned", "tree 2", "contrast 1 in trees 1 and 2", "contrast 2 in trees 1 and 2",
            "tree 3", "rest starts", "rest returned", "tree 4", "rest 1 in trees 3 and 4", "rest 2 in trees 3 and 4",
        ])
        #expect(outcome.issues.map { [$0.message, $0.element] } == [["contrast 1", "tree 2"], ["rest 1", "tree 4"]])
        #expect(outcome.failure == nil)
    }

    /// A call that threw keeps what it raised before, judged the same way; one that raised nothing reads no second tree.
    @Test @MainActor func aCallThatThrewIsJudgedTooAndACleanOneReadsOneTree() {
        struct Stopped: Error {}
        var reads = 0
        let outcome = auditStep(types: .all) { (call, collect: @escaping (String) -> Void) in
            guard call == .contrast else { return }
            collect("test input")
            throw Stopped()
        } tree: { reads += 1 } judge: { (raised: String, _: Void, _: Void) in
            IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: raised, element: "test input")
        }
        #expect(outcome.issues.map(\.message) == ["test input"])
        #expect(outcome.failure?.hasPrefix("accessibility audit of contrast failed after 1 issue: ") == true, "\(outcome.failure ?? "nil")")
        #expect(reads == 3)  // before and after the call that raised one, before the other
    }

    // test input: an audit issue
    let issue = IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input: low contrast", element: "staticText:test input")
    // test input: a second audit issue
    let other = IzzyDSUITestKit.Issue(rule: "ios/a11y-hit-region", message: "test input: small", element: "button:test input")
    struct Broke: LocalizedError { var errorDescription: String? { "test input: audit broke" } }

    @Test func keepsTheIssuesOfACompletedAudit() {
        let outcome = runAudit(types: .all) { _, deliver in deliver(issue) }
        #expect(outcome == AuditOutcome(issues: [issue, issue], audits: auditNames(.all), failure: nil))
    }

    // T08
    @Test func keepsTheIssuesDeliveredBeforeTheAuditThrew() {
        let outcome = runAudit(types: .contrast) { _, deliver in
            deliver(issue)
            throw Broke()
        }
        #expect(outcome.issues == [issue])
        #expect(outcome.audits == [])
        #expect(outcome.failure == "accessibility audit of contrast failed after 1 issue: test input: audit broke")
    }

    // One audit call holding several types can make contrast sample a stale frame after another type re-lays the
    // view out (Xcode 27.0, iOS 27.0), so contrast runs in a call of its own, first.
    @Test func contrastRunsInItsOwnCallBeforeTheOtherTypes() {
        #expect(auditCalls(.all) == [.contrast, XCUIAccessibilityAuditType.all.subtracting(.contrast)])
        #expect(auditCalls(XCUIAccessibilityAuditType.all.subtracting(.dynamicType))
            == [.contrast, XCUIAccessibilityAuditType.all.subtracting([.contrast, .dynamicType])])
    }

    @Test func aSingleTypeOrNoContrastIsOneCall() {
        #expect(auditCalls(.contrast) == [.contrast])
        #expect(auditCalls([.hitRegion, .textClipped]) == [[.hitRegion, .textClipped]])
    }

    @Test func runsEachCallInOrderAndKeepsEveryIssue() {
        var called: [XCUIAccessibilityAuditType] = []
        let outcome = runAudit(types: .all) { types, deliver in
            called.append(types)
            deliver(types == .contrast ? issue : other)
        }
        #expect(called == auditCalls(.all))
        #expect(outcome == AuditOutcome(issues: [issue, other], audits: auditNames(.all), failure: nil))
    }

    @Test func aCallThatThrowsDoesNotStopTheNextAndEveryFailureIsKept() {
        let outcome = runAudit(types: .all) { types, deliver in
            deliver(types == .contrast ? issue : other)
            throw Broke()
        }
        #expect(outcome.issues == [issue, other])
        #expect(outcome.audits == [])
        #expect(outcome.failure == "accessibility audit of contrast failed after 1 issue: test input: audit broke; "
            + "accessibility audit of element-detection, hit-region, sufficient-element-description, dynamic-type, "
            + "text-clipped, trait failed after 1 issue: test input: audit broke")
    }

    @Test func theCallThatCompletedIsNotListedWhenAnotherThrew() {
        let outcome = runAudit(types: .all) { types, deliver in
            if types != .contrast { throw Broke() }
        }
        #expect(outcome.issues == [])
        #expect(outcome.audits == [])
        #expect(outcome.failure == "accessibility audit of element-detection, hit-region, sufficient-element-description, "
            + "dynamic-type, text-clipped, trait failed after 0 issues: test input: audit broke")
    }
}
