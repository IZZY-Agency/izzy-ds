import SnapshotTesting
import UIKit
import XCTest

/// The plan's `snapshot.record`.
public enum SnapshotRecord: String, Sendable {
    /// Compare only; a missing reference is an `ios/snapshot-missing` issue.
    case never
    /// Record a missing reference, compare an existing one.
    case missing
    /// Record every reference, replacing what is there.
    case all
}

/// The plan's `record` value; nil for anything else (`failed` included: the plan has no such mode).
public func recordMode(_ value: String) -> SnapshotRecord? {
    SnapshotRecord(rawValue: value)
}

public struct SnapshotOutcome: Equatable, Sendable {
    /// `compared` or `recorded`.
    public let snapshot: String
    public let issue: Issue?
}

/// Compares `image` with the reference at `reference`, or records it, as `record` says. The comparison is
/// swift-snapshot-testing's image diffing (pinned 1.19.7); the kit owns the path and the modes.
///
/// - The reference is written only when recording: `all`, or `missing` with no file there.
/// - On every issue the actual image is written to `failedImage`, which the issue's message names;
///   an older file there is removed first, so it always belongs to this run.
/// - A reference that does not decode as an image is an `ios/snapshot-mismatch` issue, checked before the
///   library's decoder (which force-unwraps), so the units after it still run.
public func compareSnapshot(
    _ image: UIImage,
    reference: String,
    failedImage: String,
    record: SnapshotRecord,
    precision: Float,
    perceptualPrecision: Float
) -> SnapshotOutcome {
    let diffing = Diffing<UIImage>.image(precision: precision, perceptualPrecision: perceptualPrecision, scale: image.scale)
    let fileManager = FileManager.default
    let actual = diffing.toData(image)
    try? fileManager.removeItem(atPath: failedImage)

    func write(_ path: String) throws {
        let url = URL(fileURLWithPath: path)
        try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try actual.write(to: url, options: .atomic)
    }
    func issue(_ rule: String, _ text: String) -> SnapshotOutcome {
        do {
            try write(failedImage)
            return SnapshotOutcome(snapshot: "compared", issue: Issue(rule: rule, message: "\(text); the actual image is \(failedImage)", element: "snapshot"))
        } catch {
            return SnapshotOutcome(snapshot: "compared", issue: Issue(rule: rule, message: "\(text); the actual image could not be kept: \(error.localizedDescription)", element: "snapshot"))
        }
    }
    func recorded() -> SnapshotOutcome {
        do {
            try write(reference)
            return SnapshotOutcome(snapshot: "recorded", issue: nil)
        } catch {
            return issue("ios/snapshot-mismatch", "reference \(reference) could not be recorded: \(error.localizedDescription)")
        }
    }

    if record == .all { return recorded() }
    guard fileManager.fileExists(atPath: reference) else {
        return record == .missing ? recorded() : issue("ios/snapshot-missing", "no reference at \(reference), and recording is off")
    }
    guard let data = fileManager.contents(atPath: reference), UIImage(data: data) != nil else {
        let size = fileManager.contents(atPath: reference)?.count ?? 0
        return issue("ios/snapshot-mismatch", "reference \(reference) is not a decodable image (\(size) bytes)")
    }
    guard let (failure, _) = diffing.diffV2(diffing.fromData(data), image) else {
        return SnapshotOutcome(snapshot: "compared", issue: nil)
    }
    return issue("ios/snapshot-mismatch", "snapshot does not match reference \(reference): \(failure.trimmingCharacters(in: .whitespacesAndNewlines))")
}

/// Compares (or records) the canvas screenshot at the unit's snapshot path.
@MainActor
func snapshotStep(_ canvas: XCUIElement, unit: RunUnit, plan: RunPlan, record: SnapshotRecord) -> SnapshotOutcome {
    compareSnapshot(
        canvas.screenshot().image,
        reference: snapshotPath(directory: plan.snapshot.directory, unit: unit),
        failedImage: failedSnapshotPath(reportPath: plan.reportPath, unit: unit),
        record: record,
        precision: plan.snapshot.precision,
        perceptualPrecision: plan.snapshot.perceptualPrecision
    )
}
