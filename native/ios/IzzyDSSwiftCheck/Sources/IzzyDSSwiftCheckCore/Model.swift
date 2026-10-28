import Foundation

/// The checker protocol version. `--version` prints it, and requests and responses carry it.
public let protocolVersion = 1

/// What the adapter sends on stdin (`check --request -`).
public struct CheckRequest: Codable, Equatable, Sendable {
    public var version: Int
    /// Absolute repo root. `files` and `contextFiles` are relative to it.
    public var root: String
    /// Repo-relative POSIX paths to report findings and usage for.
    public var files: [String]
    /// The whole iOS source set: the name table and `gallery` are built from it.
    public var contextFiles: [String]
    /// Swift symbols of the registry tokens, e.g. `Color.ds.textDefault`.
    public var registry: [String]
    /// Absolute path to the kit's `rules.json`.
    public var rules: String

    public init(version: Int, root: String, files: [String], contextFiles: [String], registry: [String], rules: String) {
        self.version = version
        self.root = root
        self.files = files
        self.contextFiles = contextFiles
        self.registry = registry
        self.rules = rules
    }
}

/// An inline suppression observed at a finding (Plan 0 `Finding.suppression`).
public struct Suppression: Codable, Equatable, Sendable {
    public var marker: String
    public var reason: String?

    public init(marker: String, reason: String?) {
        self.marker = marker
        self.reason = reason
    }
}

/// Plan 0's `Finding`, with the keys a source-stage iOS finding carries.
public struct Finding: Codable, Equatable, Sendable {
    public var rule: String
    public var scope: String
    public var stage: String
    public var message: String
    public var file: String
    public var line: Int
    /// Enclosing declaration names joined with `.`, e.g. `DSButton.body`; empty at file scope.
    public var symbol: String
    public var snippet: String
    public var suppression: Suppression?

    public init(rule: String, message: String, file: String, line: Int, symbol: String, snippet: String, suppression: Suppression? = nil) {
        self.rule = rule
        self.scope = "ios"
        self.stage = "source"
        self.message = message
        self.file = file
        self.line = line
        self.symbol = symbol
        self.snippet = snippet
        self.suppression = suppression
    }
}

/// An `IzzyGalleryState("<component>", "<state>")` registration.
public struct GalleryEntry: Codable, Equatable, Sendable {
    public var component: String
    public var state: String
    public var file: String
    public var line: Int

    public init(component: String, state: String, file: String, line: Int) {
        self.component = component
        self.state = state
        self.file = file
        self.line = line
    }
}

/// What `check` writes to stdout.
public struct CheckResponse: Codable, Equatable, Sendable {
    public var version: Int
    /// Sorted by file, line, rule.
    public var findings: [Finding]
    /// Registry symbols each file in `files` uses, sorted and unique.
    public var usage: [String: [String]]
    public var gallery: [GalleryEntry]

    public init(version: Int, findings: [Finding], usage: [String: [String]], gallery: [GalleryEntry]) {
        self.version = version
        self.findings = findings
        self.usage = usage
        self.gallery = gallery
    }
}

/// A malformed request or an unreadable file. The CLI writes `message` as its one stderr line and exits 2.
public struct CheckError: Error, Equatable, CustomStringConvertible {
    public let message: String

    public init(_ message: String) {
        self.message = message.split(whereSeparator: \.isNewline).joined(separator: " ")
    }

    public var description: String { message }
}

/// Decodes a request; `runCheck` validates it.
public func decodeRequest(_ data: Data) throws -> CheckRequest {
    do {
        return try JSONDecoder().decode(CheckRequest.self, from: data)
    } catch let error as DecodingError {
        throw CheckError("malformed request: \(describe(error))")
    }
}

/// Encodes a response: sorted keys, unescaped slashes, a trailing newline.
public func encodeResponse(_ response: CheckResponse) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(response) + Data("\n".utf8)
}

/// The whole `check` subcommand on bytes: request JSON in, response JSON out.
public func runCheck(requestData: Data) throws -> Data {
    try encodeResponse(runCheck(decodeRequest(requestData)))
}

func validate(_ request: CheckRequest) throws {
    guard request.version == protocolVersion else {
        throw CheckError("malformed request: version \(request.version) isn't supported (expected \(protocolVersion))")
    }
    guard request.root.hasPrefix("/") else { throw CheckError("malformed request: root must be an absolute path") }
    guard request.rules.hasPrefix("/") else { throw CheckError("malformed request: rules must be an absolute path") }
    for file in request.files + request.contextFiles
    where file.isEmpty || file.hasPrefix("/") || file.split(separator: "/", omittingEmptySubsequences: false).contains("..") {
        throw CheckError("malformed request: \"\(file)\" isn't a repo-relative path")
    }
    let context = Set(request.contextFiles)
    if let outside = request.files.first(where: { !context.contains($0) }) {
        throw CheckError("malformed request: \"\(outside)\" is in files but not in contextFiles")
    }
}

func describe(_ error: DecodingError) -> String {
    func path(_ context: DecodingError.Context) -> String {
        context.codingPath.isEmpty ? "the top level" : context.codingPath.map(\.stringValue).joined(separator: ".")
    }
    switch error {
    case .dataCorrupted(let context):
        return context.codingPath.isEmpty ? "not valid JSON" : "invalid value at \(path(context))"
    case .keyNotFound(let key, let context):
        let parent = context.codingPath.isEmpty ? "" : " in \(path(context))"
        return "missing key \"\(key.stringValue)\"\(parent)"
    case .typeMismatch(_, let context), .valueNotFound(_, let context):
        return "wrong type at \(path(context))"
    @unknown default:
        return "undecodable"
    }
}
