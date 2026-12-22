import Foundation

/// A plan the runner refuses before it launches anything. The description names the field.
public struct RunPlanError: Error, CustomStringConvertible, Equatable {
    public let field: String
    public let problem: String
    public var description: String { "run plan \(field): \(problem)" }
}

/// The supported `minTarget` range, in points. 44 pt is the floor of the izzy-ds baseline (Task 8's
/// `parseMinTarget` never writes less), so a smaller value means the plan was not written by Task 8. 200 pt is
/// a generous ceiling well under the narrowest iPhone width (320 pt): a larger value is a unit slip, and would
/// fail every control.
public let minTargetRange: ClosedRange<Double> = 44...200

/// Checks the whole plan in one place before the first unit runs: version, target app, record mode, paths, ids,
/// numbers, and the files the run owns (one reference per unit, all under `snapshot.directory`, none of them a
/// failed-snapshot file or the report).
public func validatePlan(_ plan: RunPlan) throws {
    func fail(_ field: String, _ problem: String) -> RunPlanError { RunPlanError(field: field, problem: problem) }
    guard plan.version == 1 else { throw fail("version", "\(plan.version) is not supported (expected 1)") }
    guard !plan.bundleId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw fail("bundleId", "is empty") }
    guard recordMode(plan.snapshot.record) != nil else {
        throw fail("snapshot.record", "'\(plan.snapshot.record)' is not never, missing or all")
    }
    for (field, path) in [("reportPath", plan.reportPath), ("snapshot.directory", plan.snapshot.directory)] {
        guard path.hasPrefix("/") else { throw fail(field, "'\(path)' is not an absolute path") }
    }
    for (field, value) in [("snapshot.precision", plan.snapshot.precision), ("snapshot.perceptualPrecision", plan.snapshot.perceptualPrecision)] {
        guard value.isFinite, (0...1).contains(value) else { throw fail(field, "\(value) is outside 0...1") }
    }
    var ids: [String: Int] = [:]
    var files: [String: Int] = [:]
    var failedImages: [String: Int] = [:]
    // One file under two spellings: `.`, `..` and `//` removed, and case folded, as the default macOS volume does.
    func fileKey(_ path: String) -> String { (path as NSString).standardizingPath.lowercased() }
    let root = URL(fileURLWithPath: plan.snapshot.directory).standardizedFileURL.path + "/"
    for (index, unit) in plan.units.enumerated() {
        let at = "units[\(index)]"
        for (name, value) in [("id", unit.id), ("component", unit.component), ("state", unit.state), ("configKey", unit.configKey)] {
            guard !value.isEmpty else { throw fail("\(at).\(name)", "is empty") }
        }
        if let first = ids[unit.id] { throw fail("\(at).id", "'\(unit.id)' is also units[\(first)].id") }
        ids[unit.id] = index
        guard unit.minTarget.isFinite, minTargetRange.contains(unit.minTarget) else {
            throw fail("\(at).minTarget", "\(unit.minTarget) is outside 44...200 pt")
        }
        let path = snapshotPath(directory: plan.snapshot.directory, unit: unit)
        guard URL(fileURLWithPath: path).standardizedFileURL.path.hasPrefix(root) else {
            throw fail(at, "its snapshot file \(path) is not under snapshot.directory")
        }
        let folded = fileKey(path)
        if let first = files[folded] {
            throw fail(at, "its snapshot file \(path) is units[\(first)]'s (names that differ only in case share a file)")
        }
        files[folded] = index
        failedImages[fileKey(failedSnapshotPath(reportPath: plan.reportPath, unit: unit))] = index
    }
    // The runner removes and writes the failed-snapshot files and rewrites the report: none may be a reference.
    for (index, unit) in plan.units.enumerated() {
        let path = snapshotPath(directory: plan.snapshot.directory, unit: unit)
        if let other = failedImages[fileKey(path)] {
            let whose = other == index ? "its" : "units[\(other)]'s"
            throw fail("snapshot.directory", "units[\(index)]'s reference \(path) is also \(whose) failed-snapshot file")
        }
    }
    if let index = files[fileKey(plan.reportPath)] {
        throw fail("reportPath", "it is units[\(index)]'s reference \(plan.reportPath)")
    }
}
