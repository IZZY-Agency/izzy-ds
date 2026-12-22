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

/// What one unit's audit gave: its issues, the type names it completed (`audits`), and why it stopped, if it did.
public struct AuditOutcome: Equatable, Sendable {
    public let issues: [Issue]
    /// Empty when the audit did not complete: a cut-short audit judged no type in full.
    public let audits: [String]
    public let failure: String?

    public init(issues: [Issue], audits: [String], failure: String?) {
        self.issues = issues
        self.audits = audits
        self.failure = failure
    }
}

/// Runs an audit through `perform`, which hands each issue to `deliver`. Issues delivered before the audit
/// throws are kept: the handler already took them from XCTest, so the report is the only place they show.
@MainActor
public func runAudit(types: XCUIAccessibilityAuditType, _ perform: (_ deliver: @escaping (Issue) -> Void) throws -> Void) -> AuditOutcome {
    final class Collected { var issues: [Issue] = [] }
    let collected = Collected()
    var issues: [Issue] { collected.issues }
    do {
        try perform { collected.issues.append($0) }
    } catch {
        let count = issues.count == 1 ? "1 issue" : "\(issues.count) issues"
        return AuditOutcome(issues: issues, audits: [], failure: "accessibility audit failed after \(count): \(error.localizedDescription)")
    }
    return AuditOutcome(issues: issues, audits: auditNames(types), failure: nil)
}

/// Whether an audit issue is reported. WCAG 1.4.3 exempts an inactive control from the contrast minimum, and the web
/// adapter's axe run skips disabled elements, so a contrast issue on an element that is not enabled is dropped. Every
/// other audit type reports whatever the element's state.
public func reportsAuditIssue(_ type: XCUIAccessibilityAuditType, elementEnabled: Bool) -> Bool {
    type != .contrast || elementEnabled
}

/// Turns XCTest's audit issues into report issues.
@MainActor
enum AuditRecorder {
    static func issue(_ issue: XCUIAccessibilityAuditIssue) -> Issue {
        Issue(rule: auditRuleName(issue.auditType), message: issue.compactDescription, element: name(issue.element))
    }

    /// Whether the issue's element is enabled, from its snapshot. XCTest reports a disabled SwiftUI button's contrast
    /// issue on the button itself, whose snapshot says it is not enabled (Xcode 27.0, iOS 27.0). An element it can't
    /// read counts as enabled, so its issue is reported.
    static func isEnabled(_ element: XCUIElement?) -> Bool {
        guard let element, let snapshot = try? element.snapshot() else { return true }
        return snapshot.isEnabled
    }

    private static func name(_ element: XCUIElement?) -> String {
        // snapshot() throws instead of failing the test when the element is gone
        guard let element, let snapshot = try? element.snapshot() else { return "" }
        return elementName(identifier: snapshot.identifier, type: snapshot.elementType, label: snapshot.label)
    }
}
