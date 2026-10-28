import SwiftSyntax

/// `ios/raw-declaration`: a `let`/`var` at any scope that holds a raw constrained value (spec §5.2
/// declaration rule). This is what catches indirection at the declaration site.
func declarationRuleFindings(_ context: FileContext) -> [CoveredFinding] {
    let visitor = DeclarationRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

/// Types whose static members are raw values: `Color.red`, `Font.title`. (`CGFloat.pi` isn't a design value.)
private let rawStaticMemberTypes: Set<String> = ["Color", "UIColor", "Font", "UIFont"]

private final class DeclarationRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [CoveredFinding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        let raw: Bool
        if let type = node.typeAnnotation.map({ annotationName($0.type) }) {
            // Annotated: its initializer, or its getter's every result, must be accepted.
            let valueContext = context.rules.declarationContext(type: type)
            raw = context.rules.rawTypes.contains(type)
                && (bindingValues(node) ?? []).contains { !context.acceptance.accepts($0, valueContext) }
        } else {
            raw = node.initializer.map { isRawRooted($0.value) } ?? false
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

    /// Whether an unannotated value is, or is a chain or operation rooted in, a raw value:
    /// `Color(…)`/`UIColor(…)`/`Font(…)`/`UIFont(…)`/`EdgeInsets(…)` with a non-accepted argument,
    /// `CGFloat(<number literal>)`, or a static colour or font member (`Color.red`, `Font.system(size: 13)`).
    private func isRawRooted(_ value: ExprSyntax) -> Bool {
        let expr = unwrapped(value)
        if let branches = branchExpressions(expr) {
            return branches.contains { $0.map(isRawRooted) ?? false }
        }
        if let sequence = expr.as(SequenceExprSyntax.self) {
            return sequence.elements.contains(where: isRawRooted)
        }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            if let type = constructedType(call), context.rules.rawTypes.contains(type) {
                if type == "CGFloat" {
                    return call.arguments.count == 1 && call.arguments.first.map { isNumberLiteral($0.expression) } == true
                }
                let valueContext = context.rules.declarationContext(type: type)
                return call.arguments.contains { !context.acceptance.accepts($0.expression, valueContext) }
            }
            guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
            return isRawRooted(ExprSyntax(member))
        }
        if let member = expr.as(MemberAccessExprSyntax.self) {
            if let text = rawStaticMember(member, of: rawStaticMemberTypes) {
                return !context.rules.declarationContext(type: nil).literals.contains(text)
            }
            return member.base.map(isRawRooted) ?? false
        }
        return false
    }
}

private func isNumberLiteral(_ expr: ExprSyntax) -> Bool {
    var expr = unwrapped(expr)
    if let prefix = expr.as(PrefixOperatorExprSyntax.self), prefix.operator.text == "-" {
        expr = prefix.expression
    }
    return expr.is(IntegerLiteralExprSyntax.self) || expr.is(FloatLiteralExprSyntax.self)
}
