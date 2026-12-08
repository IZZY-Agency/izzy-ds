import SnapshotTesting
import XCTest

/// The plan's `record` value as swift-snapshot-testing's own mode; nil for anything else.
public func recordMode(_ value: String) -> SnapshotTestingConfiguration.Record? {
    switch value {
    case "never": .never
    case "missing": .missing
    case "all": .all
    default: nil
    }
}

public struct SnapshotOutcome: Equatable, Sendable {
    /// `compared` or `recorded`.
    public let snapshot: String
    public let issue: Issue?
}

/// Classifies `verifySnapshot`'s message. The texts are swift-snapshot-testing 1.19.7's
/// (`AssertSnapshot.swift`), which the package pins exactly.
public func snapshotOutcome(_ message: String?) -> SnapshotOutcome {
    guard let message else { return SnapshotOutcome(snapshot: "compared", issue: nil) }
    if message.hasPrefix("Record mode is on. Automatically recorded snapshot")
        || message.hasPrefix("No reference was found on disk. Automatically recorded snapshot") {
        return SnapshotOutcome(snapshot: "recorded", issue: nil)
    }
    if message.hasPrefix("No reference was found on disk. New snapshot was not recorded") {
        return SnapshotOutcome(snapshot: "compared", issue: Issue(rule: "ios/snapshot-missing", message: message, element: "snapshot"))
    }
    return SnapshotOutcome(snapshot: "compared", issue: Issue(rule: "ios/snapshot-mismatch", message: message, element: "snapshot"))
}

/// Compares (or records) the canvas screenshot as `<directory>/<component>/<state>.<configKey>.png`
/// (swift-snapshot-testing sanitises both names).
@MainActor
func snapshotStep(_ canvas: XCUIElement, unit: RunUnit, settings: SnapshotSettings, record: SnapshotTestingConfiguration.Record) -> SnapshotOutcome {
    let image = canvas.screenshot().image
    let message = verifySnapshot(
        of: image,
        as: .image(precision: settings.precision, perceptualPrecision: settings.perceptualPrecision),
        named: unit.configKey,
        record: record,
        snapshotDirectory: (settings.directory as NSString).appendingPathComponent(unit.component),
        testName: unit.state
    )
    return snapshotOutcome(message)
}
