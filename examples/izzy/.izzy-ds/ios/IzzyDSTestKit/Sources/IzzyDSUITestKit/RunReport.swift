import Foundation

/// The report the runner writes after every unit, for the TypeScript side to turn into units.
public struct RunReport: Codable, Sendable, Equatable {
    public let version: Int
    public var units: [UnitReport]

    public init(version: Int, units: [UnitReport]) {
        self.version = version
        self.units = units
    }

    /// Sorted keys, pretty-printed by Foundation, unescaped slashes, then one trailing newline.
    public func jsonData() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self) + Data("\n".utf8)
    }

    /// Replaces the whole file atomically, so a crash mid-run keeps every finished unit.
    public func write(to path: String) throws {
        let url = URL(fileURLWithPath: path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try jsonData().write(to: url, options: .atomic)
    }
}

public struct UnitReport: Codable, Sendable, Equatable {
    public let id: String
    /// `ran` or `error`.
    public let status: String
    public let detail: String?
    /// The audit types that ran for this unit, by name in bit order (`auditNames`, e.g. `contrast`, `dynamic-type`);
    /// empty when the unit stopped before the audit. A type absent from this list was not judged for this unit:
    /// no finding of it means nothing, e.g. `dynamic-type` at a pinned text size.
    public let audits: [String]
    public let issues: [Issue]
    /// `compared`, `recorded` or `skipped`. Snapshot problems are issues whose rule starts with `ios/snapshot-`.
    public let snapshot: String
    /// How many times the app was launched for this unit: 1 for a comparison that matched (or missed) at once, up to 5
    /// when the state is drawn a hair apart from launch to launch (`settledSnapshot`), at least 2 for a recording;
    /// 0 when the unit was never launched. When the runner stopped during the unit, the launch it stopped in.
    public let launches: Int
    /// What the unit's result says beyond its issues: each text field judged through its marked container, by name.
    public let notes: [String]

    public init(
        id: String, status: String, detail: String?, audits: [String], issues: [Issue], snapshot: String, launches: Int, notes: [String] = []
    ) {
        self.id = id
        self.status = status
        self.detail = detail
        self.audits = audits
        self.issues = issues
        self.snapshot = snapshot
        self.launches = launches
        self.notes = notes
    }
}

public struct Issue: Codable, Sendable, Equatable {
    public let rule: String
    public let message: String
    public let element: String
    /// Of an audit's issue: the element's own accessibility identifier, empty when it has none, and how many elements of
    /// the app's tree have it, read right before that audit call and when it had returned (`auditIssue`). An exception in a
    /// spec can name the element only by an identifier that is its alone, so 1 is the one count that lets it. `nil` on every
    /// other issue.
    public let identifier: String?
    public let identifierCount: Int?
    /// Of an audit's issue whose element has an identifier: how many elements without one are printed as that identifier
    /// (`button:Open` for a button labelled Open), the larger number of the same two trees; 0 of an element without an
    /// identifier. `nil` on every other issue.
    public let lookalikeCount: Int?
    /// The element's number among the elements of its tree that are printed by the same name, failing or not
    /// (`elementNumber`), so it stays when another one stops failing (#208): 1 for the only or first one. 0 when the element
    /// was not found in the tree, or could not be told from another one. `nil` on a snapshot's issue, which has no element.
    public let elementNumber: Int?
    /// `true` when the app's tree could not be read before or after the audit call that raised this issue, so the tree that
    /// is missing shows nothing of the element (`auditIssue`); `nil` otherwise.
    public let treeUnread: Bool?

    public init(
        rule: String, message: String, element: String, identifier: String? = nil, identifierCount: Int? = nil,
        lookalikeCount: Int? = nil, elementNumber: Int? = nil, treeUnread: Bool? = nil
    ) {
        self.rule = rule
        self.message = message
        self.element = element
        self.identifier = identifier
        self.identifierCount = identifierCount
        self.lookalikeCount = lookalikeCount
        self.elementNumber = elementNumber
        self.treeUnread = treeUnread
    }
}
