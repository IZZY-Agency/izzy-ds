import SwiftSyntax

/// A finding with the source range of its node, so a later pass can tell what is already reported.
typealias CoveredFinding = (finding: Finding, range: Range<AbsolutePosition>)

func range(of node: some SyntaxProtocol) -> Range<AbsolutePosition> {
    node.positionAfterSkippingLeadingTrivia..<node.endPositionBeforeTrailingTrivia
}

func registryOnlyMessage(_ snippet: String) -> String {
    "\"\(snippet)\" isn't an izzy-ds token; use a Color.ds / Font.ds / DS symbol (spec §5.2)"
}

/// `ios/registry-only`: a constrained argument (rules.json) that isn't accepted (spec §5.2 use rule).
func useRuleFindings(_ context: FileContext) -> [CoveredFinding] {
    let visitor = UseRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

/// `ios/registry-only` for a raw colour wherever it appears, e.g. in a view-builder closure: a
/// `Color(…)`/`UIColor(…)` with a non-accepted argument, or a static colour member such as `Color.red`
/// or `UIColor.systemBackground`. Nodes inside an already-reported range aren't reported again.
func rawColorFindings(_ context: FileContext, covered: [Range<AbsolutePosition>]) -> [Finding] {
    let visitor = RawColorVisitor(context, covered: covered)
    visitor.walk(context.source.tree)
    return visitor.findings
}

private final class UseRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [CoveredFinding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        guard let name = node.calleeName else { return .visitChildren }
        for rule in context.rules.arguments(for: name, kinds: node.calleeKinds) {
            let valueContext = context.rules.context(for: rule.category)
            for value in checkedValues(rule, in: node) where !context.acceptance.accepts(value, valueContext) {
                findings.append((context.source.finding("ios/registry-only", at: value, message: registryOnlyMessage), range(of: value)))
            }
        }
        return .visitChildren
    }

    /// The expressions a rule checks in a call.
    private func checkedValues(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [ExprSyntax] {
        let ignored = Set(rule.ignore ?? [])
        let arguments = selected(rule, in: call).filter { !ignored.contains(withoutModule(compactText($0.expression))) }
        return arguments.flatMap { argument -> [ExprSyntax] in
            guard rule.elements == true || rule.elementLabel != nil else { return [argument.expression] }
            guard let array = unwrapped(argument.expression).as(ArrayExprSyntax.self) else {
                // `colors: palette` is checked as a whole; a non-literal `stops:` can't be read element by element.
                return rule.elements == true ? [argument.expression] : []
            }
            let elements = array.elements.map(\.expression)
            guard let label = rule.elementLabel else { return elements }
            return elements.compactMap { element in
                element.as(FunctionCallExprSyntax.self)?.arguments.first { $0.label?.text == label }?.expression
            }
        }
    }

    private func selected(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [LabeledExprSyntax] {
        if let label = rule.label {
            return call.arguments.filter { $0.label?.text == label }
        }
        let unlabeled: [LabeledExprSyntax] = call.arguments.filter { $0.label == nil && !$0.expression.is(ClosureExprSyntax.self) }
        switch rule.unlabeled {
        case .first?:
            return Array(unlabeled.prefix(1))
        case .all?:
            return unlabeled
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
    return withoutModule(compactText(base)) == "Edge.Set"
}

private let colorTypes: Set<String> = ["Color", "UIColor"]

private final class RawColorVisitor: SyntaxVisitor {
    let context: FileContext
    let covered: [Range<AbsolutePosition>]
    var findings: [Finding] = []

    init(_ context: FileContext, covered: [Range<AbsolutePosition>]) {
        self.context = context
        self.covered = covered
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        guard let type = constructedType(node), colorTypes.contains(type),
              node.arguments.contains(where: { !context.acceptance.accepts($0.expression, context.rules.colorContext) }) else {
            return .visitChildren
        }
        return report(node)
    }

    override func visit(_ node: MemberAccessExprSyntax) -> SyntaxVisitorContinueKind {
        guard let member = rawStaticMember(node, of: colorTypes),
              !context.rules.colorContext.literals.contains(member) else { return .visitChildren }
        return report(node)
    }

    private func report(_ node: some SyntaxProtocol) -> SyntaxVisitorContinueKind {
        let nodeRange = range(of: node)
        if !covered.contains(where: { $0.lowerBound <= nodeRange.lowerBound && nodeRange.upperBound <= $0.upperBound }) {
            findings.append(context.source.finding("ios/registry-only", at: node, message: registryOnlyMessage))
        }
        return .skipChildren
    }
}

/// `Color.red` for a static member read directly off one of `types` (`Color.red`, `SwiftUI.Color.red`),
/// other than the generated `ds` namespace and `init`; nil otherwise.
func rawStaticMember(_ node: MemberAccessExprSyntax, of types: Set<String>) -> String? {
    guard let base = node.base, let chain = nameChain(base) else { return nil }
    let type = withoutModule(chain.joined(separator: "."))
    let name = node.declName.baseName.text
    guard types.contains(type), !["ds", "init", "self", "Type"].contains(name) else { return nil }
    return "\(type).\(name)"
}
