import Foundation
import SwiftSyntax

// `entry` (Plan 5 Task 10): where the install step adds the debug gallery to an app's entry file. The adapter sends the
// file's text itself (it is the `before` of the step it plans), so the offsets are into exactly the bytes it holds. The
// edit is located only in one shape: exactly one `@main` struct, class, enum or actor that declares `App`, not inside
// `#if`, with no app delegate adaptor and no `#if` among its members, whose `var body` is an implicit getter holding one
// `WindowGroup { … }` with one trailing closure holding one view expression (a call, a member access, a name, a
// subscript or a force unwrap). Anything else is `found: false` with a reason, and the developer adds the two lines.
//
// Review H10-H12: the answer is in bytes and says everything the adapter needs, so the adapter searches no text and
// counts no lines. `importOffset` is where the import line goes: the start of the line after the last top-level import,
// a place between trivia pieces (so outside any comment) at the top level (so outside any `#if`); 0 when there is no
// such place, with `importMessage` saying why. `modifierApplied` says whether the root view's own modifier chain already
// calls `.izzyDSGallery(`; a comment, a string or another view does not count.

/// The version of `entry`'s request and answer (2: byte offsets for the import, `modifierApplied`).
public let entryVersion = 2

/// What the adapter sends on stdin (`entry --request -`). Only these three keys are accepted.
public struct EntryRequest: Codable, Equatable, Sendable {
    public var version: Int
    /// The file's repo-relative path, for messages only: the checker reads no file.
    public var file: String
    /// The file's text, exactly as the adapter read it.
    public var text: String

    public init(version: Int, file: String, text: String) {
        self.version = version
        self.file = file
        self.text = text
    }
}

/// What `entry` writes to stdout.
public struct EntryResponse: Codable, Equatable, Sendable {
    public var version: Int
    public var found: Bool
    /// UTF-8 byte offset of the start of the line after the last top-level `import`; 0 when no such place is proven.
    public var importOffset: Int
    /// Why there is no `importOffset`; absent when there is one.
    public var importMessage: String?
    /// A top-level `import IzzyDSGallery` is already there.
    public var galleryImported: Bool
    /// The root view's own modifier chain already calls `.izzyDSGallery(`.
    public var modifierApplied: Bool
    /// UTF-8 byte offset just after the WindowGroup closure's view expression; 0 when not found.
    public var modifierOffset: Int
    /// Why the edit can't be located; absent when found.
    public var message: String?

    public init(version: Int, found: Bool, importOffset: Int, importMessage: String?, galleryImported: Bool, modifierApplied: Bool, modifierOffset: Int, message: String?) {
        self.version = version
        self.found = found
        self.importOffset = importOffset
        self.importMessage = importMessage
        self.galleryImported = galleryImported
        self.modifierApplied = modifierApplied
        self.modifierOffset = modifierOffset
        self.message = message
    }
}

/// The start of the line after `decl`: the first trivia piece after its last token must be a line break.
private func lineAfter(_ decl: ImportDeclSyntax) -> (Int, String?) {
    guard let next = decl.lastToken(viewMode: .sourceAccurate)?.nextToken(viewMode: .sourceAccurate) else {
        return (0, "the last import ends the file")
    }
    var at = next.position.utf8Offset
    switch next.leadingTrivia.pieces.first {
    case .newlines(let n)? where n > 0: at += 1
    case .carriageReturnLineFeeds(let n)? where n > 0: at += 2
    case .carriageReturns(let n)? where n > 0: return (0, "the last import's line ends in a lone carriage return")
    default: return (0, "more code follows the last import on its line")
    }
    return (at, nil)
}

/// Whether the root view's own modifier chain calls `.izzyDSGallery(` (its arguments are not looked into; parentheses
/// around one unlabelled element are, review L03).
private func carriesGallery(_ view: ExprSyntax) -> Bool {
    var current: ExprSyntax? = view
    while let e = current {
        if let call = e.as(FunctionCallExprSyntax.self) {
            guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
            if member.declName.baseName.text == "izzyDSGallery" { return true }
            current = member.base
        } else if let member = e.as(MemberAccessExprSyntax.self) {
            current = member.base
        } else if let unwrap = e.as(ForceUnwrapExprSyntax.self) {
            current = unwrap.expression
        } else if let paren = e.as(TupleExprSyntax.self), paren.elements.count == 1, let only = paren.elements.first, only.label == nil {
            // review L03: `(view.izzyDSGallery(…)).padding()`: a parenthesised expression of exactly one unlabelled
            // element is that element (a function's arguments are never entered: a call steps to its callee's base)
            current = only.expression
        } else {
            return false
        }
    }
    return false
}

private final class MainFinder: SyntaxVisitor {
    var decls: [Syntax] = []
    override func visit(_ node: AttributeSyntax) -> SyntaxVisitorContinueKind {
        if node.attributeName.trimmedDescription == "main", let decl = node.parent?.parent { decls.append(decl) }
        return .skipChildren
    }
}

private let delegateAdaptors: Set<String> = ["UIApplicationDelegateAdaptor", "NSApplicationDelegateAdaptor", "WKApplicationDelegateAdaptor"]

private func isInsideIf(_ node: Syntax) -> Bool {
    var current = node.parent
    while let n = current {
        if n.is(IfConfigDeclSyntax.self) { return true }
        current = n.parent
    }
    return false
}

public func runEntry(_ request: EntryRequest) throws -> EntryResponse {
    guard request.version == entryVersion else {
        throw CheckError("malformed request: version \(request.version) isn't supported (expected \(entryVersion))")
    }
    let source = SourceFile(path: request.file, text: request.text)
    func no(_ why: String) -> EntryResponse {
        EntryResponse(version: entryVersion, found: false, importOffset: 0, importMessage: nil, galleryImported: false, modifierApplied: false, modifierOffset: 0, message: why)
    }
    if source.tree.hasError {
        let finder = FirstErrorFinder(viewMode: .all)
        finder.walk(source.tree)
        return no("it has a syntax error at line \(source.line(at: finder.earliest ?? source.tree.endPosition))")
    }
    var lastImport: ImportDeclSyntax?
    var galleryImported = false
    for item in source.tree.statements {
        guard let decl = item.item.as(ImportDeclSyntax.self) else { continue }
        lastImport = decl
        if decl.path.map(\.name.text) == ["IzzyDSGallery"] { galleryImported = true }
    }
    let (importOffset, importMessage) = lastImport.map(lineAfter) ?? (0, "it has no top-level import to add the import after")

    let finder = MainFinder(viewMode: .sourceAccurate)
    finder.walk(source.tree)
    guard finder.decls.count == 1, let main = finder.decls.first else {
        return no(finder.decls.isEmpty ? "it has no @main type" : "it has \(finder.decls.count) @main declarations")
    }
    if main.is(ExtensionDeclSyntax.self) { return no("its @main attribute is on an extension") }
    if isInsideIf(main) { return no("its @main type is inside #if") }
    let group = main.asProtocol(DeclGroupSyntax.self)
    let inherited = group?.inheritanceClause?.inheritedTypes.map { $0.type.trimmedDescription } ?? []
    guard let group, inherited.contains(where: { $0 == "App" || $0 == "SwiftUI.App" }) else {
        return no("its @main type doesn't declare App in its own declaration")
    }
    let members = group.memberBlock.members.map(\.decl)
    if members.contains(where: { $0.is(IfConfigDeclSyntax.self) }) { return no("its App type has #if among its members") }
    let variables = members.compactMap { $0.as(VariableDeclSyntax.self) }
    if variables.contains(where: { v in v.attributes.contains { $0.as(AttributeSyntax.self).map { delegateAdaptors.contains($0.attributeName.trimmedDescription) } ?? false } }) {
        return no("its App type has an app delegate adaptor")
    }
    let bodies = variables.flatMap { v in v.bindings.filter { $0.pattern.as(IdentifierPatternSyntax.self)?.identifier.text == "body" } }
    guard bodies.count == 1, let body = bodies.first else { return no("its App type doesn't have exactly one `body`") }
    guard case .getter(let statements)? = body.accessorBlock?.accessors else {
        return no("its `body` is not a computed property with one implicit getter")
    }
    guard statements.count == 1, let scene = statements.first?.item.as(ExprSyntax.self)?.as(FunctionCallExprSyntax.self),
          ["WindowGroup", "SwiftUI.WindowGroup"].contains(scene.calledExpression.trimmedDescription) else {
        return no("its `body` is not one WindowGroup { … }")
    }
    guard let closure = scene.trailingClosure, scene.additionalTrailingClosures.isEmpty else {
        return no("its WindowGroup has no single trailing closure")
    }
    guard closure.statements.count == 1, let view = closure.statements.first?.item.as(ExprSyntax.self),
          view.is(FunctionCallExprSyntax.self) || view.is(MemberAccessExprSyntax.self) || view.is(DeclReferenceExprSyntax.self)
            || view.is(SubscriptCallExprSyntax.self) || view.is(ForceUnwrapExprSyntax.self) else {
        return no("its WindowGroup closure is not one view expression")
    }
    return EntryResponse(version: entryVersion, found: true, importOffset: importOffset, importMessage: importMessage,
                         galleryImported: galleryImported, modifierApplied: carriesGallery(view),
                         modifierOffset: view.endPositionBeforeTrailingTrivia.utf8Offset, message: nil)
}

/// A request of `entry` or `registry` from its JSON bytes: an unknown key, a missing one or a wrong type is refused.
func decodeStrictRequest<T: Decodable>(_ data: Data, allowed: Set<String>) throws -> T {
    if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        if let extra = object.keys.sorted().first(where: { !allowed.contains($0) }) {
            throw CheckError("malformed request: unknown key \"\(extra)\"")
        }
    }
    do {
        return try JSONDecoder().decode(T.self, from: data)
    } catch let error as DecodingError {
        throw CheckError("malformed request: \(describe(error))")
    }
}

/// An answer as the checker prints it: pretty, sorted keys, slashes as they are, one trailing newline.
func encodeAnswer<T: Encodable>(_ answer: T) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(answer) + Data("\n".utf8)
}

/// The whole `entry` subcommand on bytes: request JSON in, response JSON out. An unknown key is refused.
public func runEntry(requestData: Data) throws -> Data {
    let request: EntryRequest = try decodeStrictRequest(requestData, allowed: ["version", "file", "text"])
    return try encodeAnswer(runEntry(request))
}
