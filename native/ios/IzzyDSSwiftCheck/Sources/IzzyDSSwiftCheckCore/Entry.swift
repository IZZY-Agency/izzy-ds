import Foundation
import SwiftSyntax

// `entry` (Plan 5 Task 10): where the install step adds the debug gallery to an app's entry file. The adapter sends the
// file's text itself (it is the `before` of the step it plans), so the offsets are into exactly the bytes it holds. The
// edit is located only in one shape: exactly one `@main` struct, class, enum or actor that declares `App`, not inside
// `#if`, with no app delegate adaptor and no `#if` among its members, whose `var body` is an implicit getter holding one
// `WindowGroup { … }` with one trailing closure holding one view expression (a call, a member access, a name, a
// subscript or a force unwrap). Anything else is `found: false` with a reason, and the developer adds the two lines.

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
    /// 1-based line of the last top-level `import` (imports inside `#if` don't count); 0 when there is none.
    public var importLine: Int
    /// UTF-8 byte offset just after the WindowGroup closure's view expression; 0 when not found.
    public var modifierOffset: Int
    /// A top-level `import IzzyDSGallery` is already there.
    public var galleryImported: Bool
    /// Why the edit can't be located; absent when found.
    public var message: String?

    public init(version: Int, found: Bool, importLine: Int, modifierOffset: Int, galleryImported: Bool, message: String?) {
        self.version = version
        self.found = found
        self.importLine = importLine
        self.modifierOffset = modifierOffset
        self.galleryImported = galleryImported
        self.message = message
    }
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
    guard request.version == protocolVersion else {
        throw CheckError("malformed request: version \(request.version) isn't supported (expected \(protocolVersion))")
    }
    let source = SourceFile(path: request.file, text: request.text)
    func no(_ why: String) -> EntryResponse {
        EntryResponse(version: protocolVersion, found: false, importLine: 0, modifierOffset: 0, galleryImported: false, message: why)
    }
    if source.tree.hasError {
        let finder = FirstErrorFinder(viewMode: .all)
        finder.walk(source.tree)
        return no("it has a syntax error at line \(source.line(at: finder.earliest ?? source.tree.endPosition))")
    }
    var importLine = 0
    var galleryImported = false
    for item in source.tree.statements {
        guard let decl = item.item.as(ImportDeclSyntax.self) else { continue }
        importLine = source.line(at: decl.endPositionBeforeTrailingTrivia)
        if decl.path.map(\.name.text) == ["IzzyDSGallery"] { galleryImported = true }
    }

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
    return EntryResponse(version: protocolVersion, found: true, importLine: importLine,
                         modifierOffset: view.endPositionBeforeTrailingTrivia.utf8Offset, galleryImported: galleryImported, message: nil)
}

/// The whole `entry` subcommand on bytes: request JSON in, response JSON out. An unknown key is refused.
public func runEntry(requestData: Data) throws -> Data {
    if let object = try? JSONSerialization.jsonObject(with: requestData) as? [String: Any] {
        let allowed: Set<String> = ["version", "file", "text"]
        if let extra = object.keys.sorted().first(where: { !allowed.contains($0) }) {
            throw CheckError("malformed request: unknown key \"\(extra)\"")
        }
    }
    let request: EntryRequest
    do {
        request = try JSONDecoder().decode(EntryRequest.self, from: requestData)
    } catch let error as DecodingError {
        throw CheckError("malformed request: \(describe(error))")
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(runEntry(request)) + Data("\n".utf8)
}
