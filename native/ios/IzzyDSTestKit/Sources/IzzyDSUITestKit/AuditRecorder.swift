import XCTest

/// The one table of audit types: it names a type in the report's `audits` and in a finding's rule id
/// (`ios/a11y-<name>`), so the two can't drift. These are the types the iOS SDK defines
/// (`XCUIAccessibilityAuditTypes.h`, Xcode 27.0), in bit order. `action` (1 << 32) and `parentChild`
/// (1 << 33) exist only in the macOS SDK, so an iOS audit never runs them and they are not listed.
let auditTypeTable: [(bit: UInt64, name: String)] = [
    (1 << 0, "contrast"),
    (1 << 1, "element-detection"),
    (1 << 2, "hit-region"),
    (1 << 3, "sufficient-element-description"),
    (1 << 16, "dynamic-type"),
    (1 << 17, "text-clipped"),
    (1 << 18, "trait"),
]

/// `ios/a11y-<name>` for an issue's single audit type, else `ios/a11y-raw-<rawValue>`.
public func auditRuleName(_ type: XCUIAccessibilityAuditType) -> String {
    auditTypeTable.first { $0.bit == type.rawValue }.map { "ios/a11y-\($0.name)" } ?? "ios/a11y-raw-\(type.rawValue)"
}

/// The names of the iOS audit types in `types`, in bit order, for the report's `audits`.
public func auditNames(_ types: XCUIAccessibilityAuditType) -> [String] {
    auditTypeTable.filter { types.rawValue & $0.bit != 0 }.map(\.name)
}

/// The audit to run for a unit. When the gallery pins the text size (any size but the system's
/// `large`), the Dynamic Type audit is left out: it changes the text size to probe scaling, and a
/// size pinned through `traitOverrides` makes it flag every text (observed on Xcode 27.0, iOS 27.0).
/// That type is judged in the unit at the system size instead.
public func auditTypes(expectedCanvas: String) -> XCUIAccessibilityAuditType {
    expectedCanvas.contains("|size=large|") ? .all : XCUIAccessibilityAuditType.all.subtracting(.dynamicType)
}

/// Collects every audit issue. The audit's handler returns `true` for each, so XCTest records
/// none of them as a failure: `check` applies the one izzy-ds baseline instead.
@MainActor
public final class AuditRecorder {
    public private(set) var issues: [Issue] = []

    public init() {}

    public func add(_ issue: XCUIAccessibilityAuditIssue) {
        issues.append(Issue(rule: auditRuleName(issue.auditType), message: issue.compactDescription, element: name(issue.element)))
    }

    private func name(_ element: XCUIElement?) -> String {
        // snapshot() throws instead of failing the test when the element is gone
        guard let element, let snapshot = try? element.snapshot() else { return "" }
        return elementName(identifier: snapshot.identifier, type: snapshot.elementType, label: snapshot.label)
    }
}
