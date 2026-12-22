import Foundation
import SwiftParser
import SwiftSyntax

/// Runs `check`: findings and usage for `files`; the name table and gallery from `contextFiles`.
///
/// Design limits (ruling F13):
/// - The checker sees only `contextFiles`. A name it finds no declaration for there is a runtime value and
///   is accepted: closure members such as `proxy.size.width`, and `Type.member` on a type from outside the
///   set (`CGSize.zero`, `Metrics.gap` from a package). A raw value hidden in a package isn't seen.
/// - Names resolve scope-first (F12): locals and parameters visible at the use, then the enclosing type's
///   members, then members of the type a chain's prefix names. Where none of those applies, every
///   declaration of the name in `contextFiles` must be accepted (the conservative by-name fallback), so an
///   unrelated raw declaration of the same name can flag a use.
/// - `Text(name)` (`ios/text-unlocalized`) is judged by the declarations the name can refer to (#148): resolved
///   scope-first, and without those that can't be the one meant: `private` or `fileprivate` in another file, a local
///   out of scope, and, in the by-name fallback, a member of a context struct, enum, actor or class that is neither
///   around the use nor its superclass. Where the checker can't tell a type is unrelated (a protocol's or an external
///   type's extension, a member read through a value it can't type), the declaration still decides, and the finding
///   names the one that did, by file and line ("may refer to" when the name was judged by name, not resolved). A local
///   answers only after its declaration and never in its own `guard`'s failure block; a global doesn't hide a member
///   the type may inherit; a receiver is typed only through what the file can see; `$name` has no referent. Tuple
///   fields, array elements and function-local types of one name are not typed (issue #150).
/// - Calls resolve owner-first (L2, M4): a method called on a value or type declared in `contextFiles` is judged
///   by that type's function; a bare call inside a type, like a `self.` call, by the type's own or inherited
///   methods, then by the enclosing types', then by globals, never by another type's methods. A method on a
///   value of an external or unknown type is runtime unless an argument is raw (L3, M1). Nested types are keyed
///   by qualified name and looked up as Swift does: in the current type and its context superclasses, then
///   along the enclosing types, then at top level (L4).
/// - A call's result isn't typed by the function's declared return type, and neither is an `if let` / `guard
///   let` binding to a member chain (`if let theme = self.theme`). A member read through such a value
///   (`m.gap` after `let m = makeMetrics()`) resolves by name, to every member of that name (the conservative
///   fallback), and a method called on it is runtime only when the value itself is (K4, L3; M10).
/// - Static helpers of the same name on `Font` and `UIFont` (or `Color` and `UIColor`) are merged when an
///   implicit member is judged (`.font(.cardTitle())`): every one of them must return accepted values (M10).
/// - A global is preferred over a property inherited through a protocol extension: lookup through conformances
///   isn't modelled (H6). Calls follow M4 instead.
/// - A hand-written dynamic colour provider (`UIColor { traits in … }`) is flagged even when built from tokens:
///   tokens already adapt to appearance, so such a provider should use the token directly (H7).
/// - A free-function call resolved by name to an unrelated overload can still mark an argument (H3).
/// - Members reached through a closure parameter (`ForEach(rows) { row in row.duration }`) are runtime: the
///   parameter's type isn't inferred (J2).
/// - Results inside a declaration cycle (`var a = b + c; var b = a`) depend on the order they are judged in;
///   Swift rejects most such cycles itself (K9).
/// - A local function whose result comes from its parameter is runtime, so a literal passed to it
///   (`pt(16) * 1`) isn't seen: the function-parameter flow isn't followed into calls (K10).
/// - A literal `[Double]` of proportions iterated by `ForEach` into a constrained position is flagged at its
///   declaration, as intended: proportions that drive layout belong in tokens, or the baseline (K11).
/// - The only way to accept a finding is the izzy-ds baseline: `izzy-ds check --accept <finding> --reason
///   "<why>"` (spec §7.5). The checker doesn't honour `swiftlint:disable`; it reports every such comment as an
///   `ios/inline-suppression` finding (G6).
public func runCheck(_ request: CheckRequest) throws -> CheckResponse {
    try validate(request)
    let rules = try Rules.load(path: request.rules)
    let registry = Set(request.registry)
    let targets = Set(request.files)
    // `validate` has checked that `files` is a subset of `contextFiles`.
    var seen: Set<String> = []
    let sources = try request.contextFiles.filter { seen.insert($0).inserted }.map { try SourceFile(root: request.root, path: $0) }
    let names = NameTable(sources.map(\.declarations))
    let acceptance = Acceptance(registry: registry, rules: rules, names: names)
    let constrained = constrainedDeclarations(sources, names: names, rules: rules)

    var findings: [Finding] = []
    var usage: [String: [String]] = [:]
    var gallery: [GalleryEntry] = []
    for source in sources {
        let galleryScan = scanGallery(source)
        gallery += galleryScan.entries
        guard targets.contains(source.path) else { continue }
        let context = FileContext(source: source, rules: rules, names: names, acceptance: acceptance, constrained: constrained)
        let reported = useRuleFindings(context) + declarationRuleFindings(context)
        findings += galleryScan.findings
        findings += reported.map(\.finding)
        findings += rawColorFindings(context, covered: reported.map(\.range))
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
    /// Declarations that reach a constrained position (ruling F9).
    let constrained: Set<Int>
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
        self.init(path: path, text: String(decoding: data, as: UTF8.self))
    }

    /// A source already read and decoded (`scan` decodes strictly; see Scan.swift).
    init(path: String, text: String) {
        self.path = path
        tree = Parser.parse(source: text)
        converter = SourceLocationConverter(fileName: path, tree: tree)
        declarations = FileDeclarations(tree, path: path, converter: converter)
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
