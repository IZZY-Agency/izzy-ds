import SwiftSyntax

/// `ios/raw-declaration`: a `let`/`var` at any scope that holds a raw constrained value (spec §5.2
/// declaration rule). This is what catches indirection across files.
func declarationRuleFindings(_ context: FileContext) -> [Finding] {
    let visitor = DeclarationRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

private final class DeclarationRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [Finding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        guard let value = node.initializer?.value else { return .visitChildren }
        let raw: Bool
        if let type = node.typeAnnotation?.type {
            raw = context.rules.rawTypes.contains(annotationName(type)) && !accepts(value)
        } else {
            raw = isRawConstructor(value)
        }
        if raw {
            // In `let a: CGFloat = 1, b = …` each binding is its own snippet, without the comma.
            let snippet = node.with(\.trailingComma, nil).trimmedDescription
            findings.append(context.source.finding("ios/raw-declaration", at: node, snippet: snippet) { snippet in
                "\"\(snippet)\" declares a raw constrained value; initialise it from a Color.ds / Font.ds / DS symbol (spec §5.2)"
            })
        }
        return .visitChildren
    }

    private func accepts(_ expr: ExprSyntax) -> Bool {
        context.acceptance.accepts(expr, context.rules.declarationContext)
    }

    /// `Color(`, `UIColor(` or `EdgeInsets(` with any non-accepted argument, `Font.system(size:` or
    /// `Font.custom(` with a size, or `CGFloat(<number literal>)`.
    private func isRawConstructor(_ value: ExprSyntax) -> Bool {
        guard let call = unwrapped(value).as(FunctionCallExprSyntax.self) else { return false }
        let callee = call.calledExpression
        let typeName: String?
        if let ref = callee.as(DeclReferenceExprSyntax.self) {
            typeName = ref.baseName.text
        } else if let member = callee.as(MemberAccessExprSyntax.self), member.declName.baseName.text == "init",
                  let base = member.base?.as(DeclReferenceExprSyntax.self) {
            typeName = base.baseName.text
        } else {
            typeName = nil
        }
        switch typeName {
        case "Color"?, "UIColor"?, "EdgeInsets"?:
            return call.arguments.contains { !accepts($0.expression) }
        case "CGFloat"?:
            return call.arguments.count == 1 && call.arguments.first.map { isNumberLiteral($0.expression) } == true
        default:
            break
        }
        guard let member = callee.as(MemberAccessExprSyntax.self),
              ["system", "custom"].contains(member.declName.baseName.text),
              member.base.map({ compactText($0) == "Font" }) ?? true else { return false }
        return call.arguments.contains { ["size", "fixedSize"].contains($0.label?.text) }
    }
}

private func isNumberLiteral(_ expr: ExprSyntax) -> Bool {
    var expr = unwrapped(expr)
    if let prefix = expr.as(PrefixOperatorExprSyntax.self), prefix.operator.text == "-" {
        expr = prefix.expression
    }
    return expr.is(IntegerLiteralExprSyntax.self) || expr.is(FloatLiteralExprSyntax.self)
}
