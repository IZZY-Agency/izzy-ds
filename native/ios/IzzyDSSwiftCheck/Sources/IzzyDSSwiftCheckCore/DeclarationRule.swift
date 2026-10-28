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
        if let annotated = node.typeAnnotation?.type {
            let annotation = annotationName(annotated)
            // An array of a raw type (`[Color]`) is judged element by element (F3). `[CGFloat]`, `[Double]` and
            // `Double`/`Float` scalars are design values only once they reach a constrained position; a scalar
            // `CGFloat` is always judged (G12, H1).
            let element = arrayElement(annotation)
            let type = element ?? annotation
            let gated = element != nil ? ["CGFloat", "Double"].contains(type) : ["Double", "Float"].contains(type)
            if let tuple = tupleElementTypes(annotated) {
                raw = rawTupleElement(tuple, node.initializer?.value, marked: marked)
            } else {
                let judged = gated ? marked : context.rules.rawTypes.contains(type)
                let valueContext = context.rules.declarationContext(type: type)
                raw = judged && (bindingValues(node) ?? []).contains { !context.acceptance.accepts($0, valueContext) }
            }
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

    /// A tuple constant whose annotation names raw types, judged element by element by position (H11).
    private func rawTupleElement(_ types: [String], _ value: ExprSyntax?, marked: Bool) -> Bool {
        guard let tuple = value.map(unwrappedTuple) ?? nil, tuple.count == types.count else { return false }
        return zip(types, tuple).contains { type, element in
            let judged = ["Double", "Float"].contains(type) ? marked : context.rules.rawTypes.contains(type)
            return judged && !context.acceptance.accepts(element, context.rules.declarationContext(type: type))
        }
    }
}

/// The element types of a tuple annotation (`(gap: CGFloat, radius: CGFloat)`), or nil for any other type.
private func tupleElementTypes(_ type: TypeSyntax) -> [String]? {
    var type = type
    while let optional = type.as(OptionalTypeSyntax.self) { type = optional.wrappedType }
    guard let tuple = type.as(TupleTypeSyntax.self), tuple.elements.count > 1 else { return nil }
    return tuple.elements.map { annotationName($0.type) }
}

/// The elements of a tuple literal (`(13, 8)`).
private func unwrappedTuple(_ value: ExprSyntax) -> [ExprSyntax]? {
    guard let tuple = value.as(TupleExprSyntax.self), tuple.elements.count > 1 else { return nil }
    return tuple.elements.map(\.expression)
}
