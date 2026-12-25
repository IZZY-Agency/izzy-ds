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

/// The audit calls that judge `types`, in order. One call holding several types can make the contrast audit sample a
/// stale frame after another type has re-laid the view out (a vertical SwiftUI `TextField`'s label, Xcode 27.0,
/// iOS 27.0), so contrast runs in a call of its own, first, and the other types in a second call.
public func auditCalls(_ types: XCUIAccessibilityAuditType) -> [XCUIAccessibilityAuditType] {
    let rest = types.subtracting(.contrast)
    guard types.contains(.contrast), !rest.isEmpty else { return [types] }
    return [.contrast, rest]
}

/// Runs the audit of `types` through `perform`, once per call of `auditCalls(types)`, which hands each issue to
/// `deliver`. Every call runs even when an earlier one threw, and the issues delivered before a call threw are kept:
/// the handler already took them from XCTest, so the report is the only place they show.
@MainActor
public func runAudit(
    types: XCUIAccessibilityAuditType,
    _ perform: (_ types: XCUIAccessibilityAuditType, _ deliver: @escaping (Issue) -> Void) throws -> Void
) -> AuditOutcome {
    final class Collected { var issues: [Issue] = [] }
    let collected = Collected()
    var failures: [String] = []
    for call in auditCalls(types) {
        let before = collected.issues.count
        do {
            try perform(call) { collected.issues.append($0) }
        } catch {
            let n = collected.issues.count - before
            let count = n == 1 ? "1 issue" : "\(n) issues"
            let names = auditNames(call).joined(separator: ", ")
            failures.append("accessibility audit of \(names) failed after \(count): \(error.localizedDescription)")
        }
    }
    guard failures.isEmpty else {
        return AuditOutcome(issues: collected.issues, audits: [], failure: failures.joined(separator: "; "))
    }
    return AuditOutcome(issues: collected.issues, audits: auditNames(types), failure: nil)
}

/// `runAudit` for issues that are judged against the app's tree. For each call, `tree` is read right before it and, when
/// the call raised something, once more when it has returned or thrown; `perform` only collects what the audit raises, and
/// `judge` turns each into an issue or drops it, with both trees. So they belong to that call of that unit, and an element
/// that was gone when the audit had ended is still in the first one (#208). A reading takes about 10 ms (Xcode 27.0).
@MainActor
func auditStep<Raised, Tree>(
    types: XCUIAccessibilityAuditType,
    perform: (_ types: XCUIAccessibilityAuditType, _ collect: @escaping (Raised) -> Void) throws -> Void,
    tree: () -> Tree,
    judge: (Raised, _ before: Tree, _ after: Tree) -> Issue?
) -> AuditOutcome {
    runAudit(types: types) { call, deliver in
        let collected = Collected<Raised>()
        let before = tree()
        defer {
            if !collected.raised.isEmpty {
                let after = tree()
                collected.raised.compactMap { judge($0, before, after) }.forEach(deliver)
            }
        }
        try perform(call) { collected.raised.append($0) }
    }
}

private final class Collected<Raised> { var raised: [Raised] = [] }

/// Whether an audit issue is reported. WCAG 1.4.3 exempts an inactive control from the contrast minimum, and the web
/// adapter's axe run skips disabled elements, so a contrast issue on an element that is not enabled is dropped. A
/// text-clipped issue on a text-entry element (`textEntryTypes`) is dropped: such an element is one line whose content
/// scrolls, and Apple's audit ("Text of this SwiftUI.UIKitTextField may be clipped at larger Dynamic Type sizes",
/// Xcode 27.0, iOS 27.0) reports what it is, a field narrower than its prompt at the largest text size. An element
/// whose type can't be read (`nil`) counts as not one. A contrast or Dynamic Type issue on an element inside a system
/// bar (`isInSystemBar`) is dropped: the bar is the system's, so its look and text size are too (the owner's ruling on
/// issue #152), and a team's own colours on a bar item are not contrast-checked. Every other issue is reported whatever
/// the element's state, type and place.
public func reportsAuditIssue(
    _ type: XCUIAccessibilityAuditType, elementEnabled: Bool, elementType: XCUIElement.ElementType?,
    elementInSystemBar: Bool = false
) -> Bool {
    if elementInSystemBar && (type == .contrast || type == .dynamicType) { return false }
    if type == .contrast { return elementEnabled }
    if type == .textClipped, let elementType, textEntryTypes.contains(elementType) { return false }
    return true
}

/// An audit issue as the report holds it: `element` is the snapshot of the issue's element, `nil` when it can't be read,
/// and `before` and `after` the app's tree as it was right before the audit call and when it had returned.
///
/// XCTest binds the issue's element to the element itself, not to its identifier (its `debugDescription`: "Descendant with
/// identity binding to AX element", Xcode 27.0). So an identifier is this element's alone (`identifierCount` 1) only when
/// each tree holds this very element once and no other one with its identifier. The count is the larger of the two trees'; it is
/// 0 when neither has a second one but a tree doesn't show the element itself, which then came, went or moved. An element
/// without an identifier that is printed as this one is counted apart (`lookalikeCount`), in the same two trees. A tree that
/// could not be read is empty, as the app's own holds at least the app, and the issue says so (`treeUnread`).
@MainActor
func auditIssue(
    _ type: XCUIAccessibilityAuditType, message: String, element: (any XCUIElementSnapshot)?,
    before: [ElementInfo], after: [ElementInfo]
) -> Issue {
    let identifier = element?.identifier ?? ""
    var count = 0
    var lookalikes = 0
    if let element, !identifier.isEmpty {
        let trees = [before, after]
        let most = { (counted: (ElementInfo) -> Bool) in trees.map { $0.filter(counted).count }.max() ?? 0 }
        count = most { $0.identifier == identifier }
        lookalikes = most { $0.identifier.isEmpty && $0.printedName == identifier }
        if count == 1, !trees.allSatisfy({ nodeIndex(of: element, in: $0) != nil }) { count = 0 }
    }
    return Issue(
        rule: auditRuleName(type), message: message,
        element: element.map { elementName(identifier: identifier, type: $0.elementType, label: $0.label) } ?? "",
        identifier: identifier, identifierCount: count, lookalikeCount: lookalikes,
        elementNumber: element.flatMap { nodeIndex(of: $0, in: after) }.map { elementNumber(at: $0, in: after) } ?? 0,
        treeUnread: before.isEmpty || after.isEmpty ? true : nil
    )
}

/// Turns XCTest's audit issues into report issues.
@MainActor
enum AuditRecorder {
    static func issue(_ issue: XCUIAccessibilityAuditIssue, before: [ElementInfo], after: [ElementInfo]) -> Issue {
        // snapshot() throws instead of failing the test when the element is gone
        auditIssue(
            issue.auditType, message: issue.compactDescription, element: try? issue.element?.snapshot(), before: before, after: after
        )
    }

    /// Whether the issue's element is enabled, from its snapshot. XCTest reports a disabled SwiftUI button's contrast
    /// issue on the button itself, whose snapshot says it is not enabled (Xcode 27.0, iOS 27.0). An element it can't
    /// read counts as enabled, so its issue is reported.
    static func isEnabled(_ element: XCUIElement?) -> Bool {
        guard let element, let snapshot = try? element.snapshot() else { return true }
        return snapshot.isEnabled
    }

    /// Whether the issue's element lies inside a system bar of the tree `infos`; an element that can't be read, or an
    /// empty tree, counts as outside, so its issue is reported.
    static func isInSystemBar(_ element: XCUIElement?, in infos: [ElementInfo]) -> Bool {
        guard let element, let snapshot = try? element.snapshot() else { return false }
        return IzzyDSUITestKit.isInSystemBar(
            snapshot.elementType, identifier: snapshot.identifier, label: snapshot.label, frame: snapshot.frame,
            in: infos
        )
    }

    /// The issue's element type, from its snapshot; `nil` when it can't be read.
    static func elementType(_ element: XCUIElement?) -> XCUIElement.ElementType? {
        guard let element, let snapshot = try? element.snapshot() else { return nil }
        return snapshot.elementType
    }
}
