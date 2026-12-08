import SwiftParser
import SwiftSyntax

/// `IzzyGalleryState("<component>", "<state>")` registrations. Literal pairs are gallery entries; any
/// other argument is an `ios/gallery-non-literal` finding, since the gallery is read from source.
func scanGallery(_ source: SourceFile) -> (entries: [GalleryEntry], findings: [Finding]) {
    let visitor = GalleryVisitor(source)
    visitor.walk(source.tree)
    return (visitor.entries, visitor.findings)
}

private final class GalleryVisitor: SyntaxVisitor {
    let source: SourceFile
    var entries: [GalleryEntry] = []
    var findings: [Finding] = []

    init(_ source: SourceFile) {
        self.source = source
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        guard node.calleeName == "IzzyGalleryState", node.arguments.count >= 2 else { return .visitChildren }
        let pair = node.arguments.prefix(2).map(\.expression)
        if let component = plainString(pair[0]), let state = plainString(pair[1]) {
            entries.append(GalleryEntry(component: component, state: state, file: source.path, line: source.line(of: node)))
        } else if let offending = pair.first(where: { plainString($0) == nil }) {
            findings.append(source.finding("ios/gallery-non-literal", at: offending) { snippet in
                "IzzyGalleryState needs plain string literals for its component and state, so the gallery can be read from source; \"\(snippet)\" isn't one (spec §6.3)"
            })
        }
        return .visitChildren
    }
}

/// The value of a string literal without interpolation.
private func plainString(_ expr: ExprSyntax) -> String? {
    expr.as(StringLiteralExprSyntax.self)?.representedLiteralValue
}
