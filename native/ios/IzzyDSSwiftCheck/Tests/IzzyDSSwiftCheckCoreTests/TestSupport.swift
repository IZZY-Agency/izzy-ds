import Foundation
import IzzyDSSwiftCheckCore

/// Paths and helpers shared by the checker tests. Every file under `Fixtures/` is a test input.
enum Fixtures {
    static let testsDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    /// The request `root` for fixture runs: file paths in requests are relative to it.
    static let dir = testsDir.appendingPathComponent("Fixtures").path
    /// The kit's `native/ios/rules.json`, i.e. the file the package ships.
    static let rules = testsDir
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // IzzyDSSwiftCheck
        .deletingLastPathComponent()  // native/ios
        .appendingPathComponent("rules.json").path
    /// Test-input registry symbols, in the shape Plan 0's `platformNames().ios` produces.
    static let registry = [
        "Color.ds.actionPrimary",
        "Color.ds.surfaceRaised",
        "Color.ds.textDefault",
        "DS.Motion.quick",
        "DS.Opacity.muted",
        "DS.Radius.control",
        "DS.Space.inlineMd",
        "Font.ds.body",
        "Font.ds.headline",
        "Font.ds.title",
    ]
}

struct RuleLine: Equatable, CustomStringConvertible {
    let rule: String
    let line: Int
    init(_ rule: String, _ line: Int) {
        self.rule = rule
        self.line = line
    }
    var description: String { "(\(rule), \(line))" }
}

/// Runs the checker over fixture files. `context` defaults to `files`.
func checkFixtures(_ files: [String], context: [String]? = nil) throws -> CheckResponse {
    try runCheck(CheckRequest(
        version: 1,
        root: Fixtures.dir,
        files: files,
        contextFiles: context ?? files,
        registry: Fixtures.registry,
        rules: Fixtures.rules
    ))
}

/// The findings of a fixture run as `(rule, line)` pairs, in response order.
func ruleLines(_ files: [String], context: [String]? = nil) throws -> [RuleLine] {
    try checkFixtures(files, context: context).findings.map { RuleLine($0.rule, $0.line) }
}
