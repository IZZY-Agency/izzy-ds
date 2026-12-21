import Foundation
import SwiftSyntax

// `registry` (Plan 5 Task 10, review L02): whether a Swift file declares the gallery registry, from its syntax tree. A
// declaration is a type named `IzzyGalleryStates` (a struct, class, enum, actor, protocol or typealias) at the top level
// of the file, also inside a top-level `#if`. A comment, a string, a use of the name (the gallery modifier, on one line
// or over several), an extension and a nested type are not. The adapter asks only about the files whose text holds the
// name; the text search is a filter, never the answer.

/// The version of `registry`'s request and answer.
public let registryVersion = 1
/// The gallery registry's type name (templates.ts galleryStatesSwift).
public let registryTypeName = "IzzyGalleryStates"

/// What the adapter sends on stdin (`registry --request -`). Only these three keys are accepted.
public struct RegistryRequest: Codable, Equatable, Sendable {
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

/// What `registry` writes to stdout.
public struct RegistryResponse: Codable, Equatable, Sendable {
    public var version: Int
    /// The file declares `IzzyGalleryStates` at its top level.
    public var declared: Bool
    /// Why it can't be told (a syntax error); absent when it can. `declared` is then false.
    public var message: String?

    public init(version: Int, declared: Bool, message: String?) {
        self.version = version
        self.declared = declared
        self.message = message
    }
}

private func declaredName(_ decl: DeclSyntax) -> String? {
    if let d = decl.as(StructDeclSyntax.self) { return d.name.text }
    if let d = decl.as(ClassDeclSyntax.self) { return d.name.text }
    if let d = decl.as(EnumDeclSyntax.self) { return d.name.text }
    if let d = decl.as(ActorDeclSyntax.self) { return d.name.text }
    if let d = decl.as(ProtocolDeclSyntax.self) { return d.name.text }
    if let d = decl.as(TypeAliasDeclSyntax.self) { return d.name.text }
    return nil
}

/// Whether `items` (the file's top level, or a top-level `#if` clause's) declare the registry type.
private func declaresRegistry(_ items: CodeBlockItemListSyntax) -> Bool {
    items.contains { item in
        guard let decl = item.item.as(DeclSyntax.self) else { return false }
        if let ifConfig = decl.as(IfConfigDeclSyntax.self) {
            return ifConfig.clauses.contains { clause in
                if case .statements(let inner)? = clause.elements { return declaresRegistry(inner) }
                return false
            }
        }
        // a backticked name is the same identifier
        return declaredName(decl).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "`")) } == registryTypeName
    }
}

public func runRegistry(_ request: RegistryRequest) throws -> RegistryResponse {
    guard request.version == registryVersion else {
        throw CheckError("malformed request: version \(request.version) isn't supported (expected \(registryVersion))")
    }
    let source = SourceFile(path: request.file, text: request.text)
    if source.tree.hasError {
        let finder = FirstErrorFinder(viewMode: .all)
        finder.walk(source.tree)
        return RegistryResponse(version: registryVersion, declared: false,
                                message: "it has a syntax error at line \(source.line(at: finder.earliest ?? source.tree.endPosition))")
    }
    return RegistryResponse(version: registryVersion, declared: declaresRegistry(source.tree.statements), message: nil)
}

/// The whole `registry` subcommand on bytes: request JSON in, response JSON out. An unknown key is refused.
public func runRegistry(requestData: Data) throws -> Data {
    let request: RegistryRequest = try decodeStrictRequest(requestData, allowed: ["version", "file", "text"])
    return try encodeAnswer(runRegistry(request))
}
