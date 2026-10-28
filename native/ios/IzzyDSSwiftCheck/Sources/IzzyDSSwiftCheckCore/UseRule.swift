import SwiftSyntax

/// A finding with the source range of its node, so a later pass can tell what is already reported.
typealias CoveredFinding = (finding: Finding, range: Range<AbsolutePosition>)

func range(of node: some SyntaxProtocol) -> Range<AbsolutePosition> {
    node.positionAfterSkippingLeadingTrivia..<node.endPositionBeforeTrailingTrivia
}

func registryOnlyMessage(_ snippet: String) -> String {
    "\"\(snippet)\" isn't an izzy-ds token; use a Color.ds / Font.ds / DS symbol (spec §5.2)"
}

/// `ios/registry-only` (spec §5.2 use rule): a constrained argument (rules.json) that isn't accepted; a
/// raw argument passed to a parameter or memberwise property declared with a raw type (ruling R2); a UIKit
/// colour property assigned a raw implicit member (ruling R5).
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
    private var reported: Set<Range<AbsolutePosition>> = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    private func report(_ value: some SyntaxProtocol) {
        // A value can be selected twice, e.g. a `Gradient.Stop` colour inside a gradient's `stops:`.
        guard reported.insert(range(of: value)).inserted else { return }
        findings.append((context.source.finding("ios/registry-only", at: value, message: registryOnlyMessage), range(of: value)))
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        if let name = node.calleeName {
            for rule in context.rules.arguments(for: name, kinds: node.calleeKinds) {
                let valueContext = context.rules.context(for: rule.category)
                for value in checkedValues(rule, in: node, valueContext) where !context.acceptance.accepts(value, valueContext) {
                    report(value)
                }
            }
        }
        checkCallSite(node)
        return .visitChildren
    }

    /// Ruling R2: a raw argument whose parameter or memberwise property in `contextFiles` is declared with
    /// a raw type (`Card(padding: 13)` for `struct Card { let padding: CGFloat }`).
    private func checkCallSite(_ call: FunctionCallExprSyntax) {
        let candidates = context.names.parameterLists(for: call)
        guard !candidates.isEmpty else { return }
        var unlabeledIndex = 0
        for argument in call.arguments {
            let label = argument.label?.text
            let position = unlabeledIndex
            if label == nil { unlabeledIndex += 1 }
            // Per candidate that has this parameter: its declared type.
            let types: [String?] = candidates.compactMap { parameters in
                if let label { return parameters.first { $0.label == label } }
                let unlabeled = parameters.filter { $0.label == nil }
                return position < unlabeled.count ? unlabeled[position] : nil
            }.map(\.type)
            // Every candidate that has this parameter must declare a raw type.
            guard !types.isEmpty, types.allSatisfy({ $0.map(context.rules.rawParameterTypes.contains) ?? false }) else { continue }
            if context.acceptance.isRawArgument(argument.expression, types: Set(types.compactMap { $0 })) {
                report(argument.expression)
            }
        }
    }

    /// Ruling R5: `view.tintColor = .red`, `label.textColor = .systemBackground` and the like.
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        if elements.count == 3, elements[1].is(AssignmentExprSyntax.self),
           let target = assignedName(elements[0]), target.count > 5, target.hasSuffix("Color"),
           context.acceptance.isRawImplicitMember(elements[2], context.rules.colorContext) {
            report(elements[2])
        }
        return .visitChildren
    }

    /// The expressions a rule checks in a call.
    private func checkedValues(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax, _ valueContext: ValueContext) -> [ExprSyntax] {
        let ignored = Set(rule.ignore ?? [])
        let arguments = selected(rule, in: call).filter { !isIgnored($0.expression, ignored) }
        return arguments.flatMap { argument -> [ExprSyntax] in
            guard rule.elements == true || rule.elementLabel != nil else { return [argument.expression] }
            guard let array = unwrapped(argument.expression).as(ArrayExprSyntax.self) else {
                // `colors: palette` is checked as a whole; `stops: myStops` through the stops it resolves to.
                guard let label = rule.elementLabel else { return [argument.expression] }
                return context.acceptance.acceptsElementArguments(argument.expression, label: label, valueContext) ? [] : [argument.expression]
            }
            let elements = array.elements.map(\.expression)
            guard let label = rule.elementLabel else { return elements }
            return elements.compactMap { element in
                element.as(FunctionCallExprSyntax.self)?.arguments.first { $0.label?.text == label }?.expression
            }
        }
    }

    /// An argument in the rule's `ignore` list, or a ternary, `if` or `switch` whose every branch is.
    private func isIgnored(_ expr: ExprSyntax, _ ignored: Set<String>) -> Bool {
        guard !ignored.isEmpty else { return false }
        let expr = unwrapped(expr)
        if ignored.contains(withoutModule(compactText(expr))) { return true }
        guard let branches = branchExpressions(expr), !branches.isEmpty else { return false }
        return branches.allSatisfy { $0.map { isIgnored($0, ignored) } ?? false }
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
/// other than the generated `ds` namespace, `init` and nested types (`Font.Weight`); nil otherwise.
func rawStaticMember(_ node: MemberAccessExprSyntax, of types: Set<String>) -> String? {
    guard let base = node.base, let chain = nameChain(base) else { return nil }
    let type = withoutModule(chain.joined(separator: "."))
    let name = node.declName.baseName.text
    guard types.contains(type), !["ds", "init", "self", "Type"].contains(name), name.first?.isUppercase != true else { return nil }
    return "\(type).\(name)"
}
