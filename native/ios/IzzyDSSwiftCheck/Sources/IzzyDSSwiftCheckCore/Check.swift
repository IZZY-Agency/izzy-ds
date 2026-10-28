import Foundation
import SwiftParser
import SwiftSyntax

/// Runs `check`: findings and usage for `files`; the name table and gallery from `contextFiles`.
public func runCheck(_ request: CheckRequest) throws -> CheckResponse {
    try validate(request)
    let rules = try Rules.load(path: request.rules)
    let registry = Set(request.registry)
    let targets = Set(request.files)
    // `files` is normally a subset of `contextFiles`; a file outside it is still read and reported.
    var seen: Set<String> = []
    let analysed = (request.contextFiles + request.files).filter { seen.insert($0).inserted }
    let sources = try analysed.map { try SourceFile(root: request.root, path: $0) }
    let names = NameTable(sources.map(\.declarations))

    var findings: [Finding] = []
    var usage: [String: [String]] = [:]
    var gallery: [GalleryEntry] = []
    for source in sources {
        let galleryScan = scanGallery(source)
        gallery += galleryScan.entries
        guard targets.contains(source.path) else { continue }
        let context = FileContext(
            source: source,
            rules: rules,
            names: names,
            acceptance: Acceptance(registry: registry, rules: rules, declarations: source.declarations)
        )
        findings += galleryScan.findings
        findings += useRuleFindings(context)
        findings += declarationRuleFindings(context)
        findings += stringRuleFindings(context)
        findings += suppressionFindings(source)
        usage[source.path] = registrySymbols(in: source, registry: registry)
    }
    findings.sort { ($0.file, $0.line, $0.rule, $0.snippet, $0.message) < ($1.file, $1.line, $1.rule, $1.snippet, $1.message) }
    gallery.sort { ($0.file, $0.line, $0.component, $0.state) < ($1.file, $1.line, $1.component, $1.state) }
    return CheckResponse(version: protocolVersion, findings: findings, usage: usage, gallery: gallery)
}

/// What every rule needs to check one file in `files`.
struct FileContext {
    let source: SourceFile
    let rules: Rules
    /// Declarations across `contextFiles`.
    let names: NameTable
    let acceptance: Acceptance
}

/// One parsed source file.
struct SourceFile {
    /// Repo-relative POSIX path, exactly as the request gave it.
    let path: String
    let tree: SourceFileSyntax
    let declarations: FileDeclarations
    private let converter: SourceLocationConverter

    init(root: String, path: String) throws {
        let url = URL(fileURLWithPath: root).appendingPathComponent(path)
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            throw CheckError("can't read \(path): \(error.localizedDescription)")
        }
        self.path = path
        tree = Parser.parse(source: String(decoding: data, as: UTF8.self))
        converter = SourceLocationConverter(fileName: path, tree: tree)
        declarations = FileDeclarations(tree)
    }

    func line(of node: some SyntaxProtocol) -> Int {
        line(at: node.positionAfterSkippingLeadingTrivia)
    }

    func line(at position: AbsolutePosition) -> Int {
        converter.location(for: position).line
    }

    /// A finding at `node`, whose `snippet` defaults to the node's trimmed source.
    func finding(_ rule: String, at node: some SyntaxProtocol, snippet: String? = nil, line: Int? = nil,
                 suppression: Suppression? = nil, message: (String) -> String) -> Finding {
        let snippet = snippet ?? node.trimmedDescription
        return Finding(
            rule: rule,
            message: message(snippet),
            file: path,
            line: line ?? self.line(of: node),
            symbol: enclosingSymbol(Syntax(node)),
            snippet: snippet,
            suppression: suppression
        )
    }
}

/// The names of the declarations enclosing `node`, outermost first, joined with `.`, e.g. `DSButton.body`.
func enclosingSymbol(_ node: Syntax) -> String {
    var names: [String] = []
    var current = node.parent
    while let ancestor = current {
        if let name = declarationName(ancestor) { names.append(name) }
        current = ancestor.parent
    }
    return names.reversed().joined(separator: ".")
}

private func declarationName(_ node: Syntax) -> String? {
    switch node.as(SyntaxEnum.self) {
    case .structDecl(let decl): decl.name.text
    case .classDecl(let decl): decl.name.text
    case .enumDecl(let decl): decl.name.text
    case .actorDecl(let decl): decl.name.text
    case .protocolDecl(let decl): decl.name.text
    case .extensionDecl(let decl): compactText(decl.extendedType)
    case .functionDecl(let decl): decl.name.text
    case .initializerDecl: "init"
    case .deinitializerDecl: "deinit"
    case .subscriptDecl: "subscript"
    // A `let`/`var` binding encloses its initializer and accessors.
    case .patternBinding(let binding): binding.pattern.as(IdentifierPatternSyntax.self)?.identifier.text
    default: nil
    }
}
