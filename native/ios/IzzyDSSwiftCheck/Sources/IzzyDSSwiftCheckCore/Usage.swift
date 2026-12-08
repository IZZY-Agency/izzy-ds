import SwiftSyntax

/// Every member access whose text is a registry symbol, sorted and unique: the tokens a file uses.
func registrySymbols(in source: SourceFile, registry: Set<String>) -> [String] {
    let visitor = UsageVisitor(registry)
    visitor.walk(source.tree)
    return visitor.symbols.sorted()
}

private final class UsageVisitor: SyntaxVisitor {
    let registry: Set<String>
    var symbols: Set<String> = []

    init(_ registry: Set<String>) {
        self.registry = registry
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: MemberAccessExprSyntax) -> SyntaxVisitorContinueKind {
        let text = compactText(node)
        if registry.contains(text) { symbols.insert(text) }
        return .visitChildren
    }
}
