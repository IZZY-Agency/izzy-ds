import SwiftSyntax

/// `ios/raw-declaration`: a `let`/`var` at any scope that holds a raw constrained value (spec §5.2
/// declaration rule). This is what catches indirection at the declaration site.
func declarationRuleFindings(_ context: FileContext) -> [CoveredFinding] {
    let visitor = DeclarationRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

private final class DeclarationRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [CoveredFinding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        // A number is a design value only once it reaches a constrained position (rulings F9, G1, G12).
        let marked = context.names.declarationID(at: node).map(context.constrained.contains) ?? false
        let raw: Bool
        if let annotation = node.typeAnnotation.map({ annotationName($0.type) }) {
            // Annotated: its initializer, or its getter's every result, must be accepted. An array of a raw
            // type (`[Color]`) is judged element by element (ruling F3).
            let type = arrayElement(annotation) ?? annotation
            let valueContext = context.rules.declarationContext(type: type)
            let judged = ["CGFloat", "Double"].contains(type) ? marked : context.rules.rawTypes.contains(type)
            raw = judged && (bindingValues(node) ?? []).contains { !context.acceptance.accepts($0, valueContext) }
        } else {
            raw = node.initializer.map { initializer in
                context.acceptance.isRawRooted(initializer.value) && (marked || !context.acceptance.isNumericRooted(initializer.value))
            } ?? false
        }
        if raw {
            // In `let a: CGFloat = 1, b = …` each binding is its own snippet, without the comma.
            let snippet = node.with(\.trailingComma, nil).trimmedDescription
            let finding = context.source.finding("ios/raw-declaration", at: node, snippet: snippet) { snippet in
                "\"\(snippet)\" declares a raw constrained value; initialise it from a Color.ds / Font.ds / DS symbol (spec §5.2)"
            }
            findings.append((finding, range(of: node)))
        }
        return .visitChildren
    }
}
