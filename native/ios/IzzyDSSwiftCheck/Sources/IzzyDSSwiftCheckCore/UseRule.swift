import SwiftSyntax

/// `ios/registry-only`: a constrained argument (rules.json) that isn't accepted (spec §5.2 use rule).
func useRuleFindings(_ context: FileContext) -> [Finding] {
    let visitor = UseRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

func registryOnlyMessage(_ snippet: String) -> String {
    "\"\(snippet)\" isn't an izzy-ds token; use a Color.ds / Font.ds / DS symbol (spec §5.2)"
}

private final class UseRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [Finding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        guard let name = node.calleeName, let argumentRules = context.rules.arguments(for: name) else { return .visitChildren }
        for rule in argumentRules {
            for argument in selected(rule, in: node)
            where !context.acceptance.accepts(argument.expression, context.rules.context(for: rule.category)) {
                findings.append(context.source.finding("ios/registry-only", at: argument.expression, message: registryOnlyMessage))
            }
        }
        return .visitChildren
    }

    private func selected(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [LabeledExprSyntax] {
        if let label = rule.label {
            return call.arguments.filter { $0.label?.text == label }
        }
        let unlabeled: [LabeledExprSyntax] = call.arguments.filter { $0.label == nil }
        switch rule.unlabeled {
        case .first?:
            guard let first = unlabeled.first, !first.expression.is(ClosureExprSyntax.self) else { return [] }
            return [first]
        case .length?:
            if unlabeled.count >= 2 { return [unlabeled[1]] }
            guard let only = unlabeled.first, !isEdgeSet(only.expression) else { return [] }
            return [only]
        case nil:
            return []
        }
    }
}

private let edgeSetMembers: Set<String> = ["top", "leading", "bottom", "trailing", "horizontal", "vertical", "all"]

/// `.horizontal`, `Edge.Set.top` or an array literal such as `[.top, .bottom]`.
private func isEdgeSet(_ expr: ExprSyntax) -> Bool {
    let expr = unwrapped(expr)
    if expr.is(ArrayExprSyntax.self) { return true }
    guard let member = expr.as(MemberAccessExprSyntax.self), edgeSetMembers.contains(member.declName.baseName.text) else { return false }
    guard let base = member.base else { return true }
    return ["Edge.Set", "SwiftUI.Edge.Set"].contains(compactText(base))
}
