import SwiftSyntax

/// `accepted(expr)`, which decides both the use rule and the declaration rule (spec §5.2).
struct Acceptance {
    let registry: Set<String>
    let rules: Rules
    let declarations: FileDeclarations

    func accepts(_ expr: ExprSyntax, _ context: ValueContext) -> Bool {
        accepts(expr, context, resolving: [])
    }

    /// `resolving` holds the names on the current resolution path, so a cycle is not accepted.
    private func accepts(_ expr: ExprSyntax, _ context: ValueContext, resolving: Set<String>) -> Bool {
        let expr = unwrapped(expr)
        // 1. a registry symbol; 2. an allowed literal for the category.
        let text = compactText(expr)
        if registry.contains(text) || context.literals.contains(text) { return true }
        // 3. an identifier or `self.x` whose every same-file declaration is accepted.
        if let name = referencedName(expr) {
            return resolves(name, context, resolving: resolving)
        }
        // 4. a ternary, `if` or `switch` expression whose every branch is accepted.
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map { accepts($0, context, resolving: resolving) } ?? false }
        }
        // 5. colour arguments skip shapes and views; their inner calls are checked by their own rules.
        if context.skipsShapeRoots, let root = rootCallName(expr), root.first?.isUppercase == true, !rules.rawTypes.contains(root) {
            return true
        }
        return false
    }

    private func resolves(_ name: String, _ context: ValueContext, resolving: Set<String>) -> Bool {
        // `$0` and friends are closure parameters; a name already being resolved is a cycle.
        guard !name.hasPrefix("$"), !resolving.contains(name) else { return false }
        let path = resolving.union([name])
        // With no same-file declaration the name comes from another file, where the declaration rule checks it.
        return (declarations.byName[name] ?? []).allSatisfy { declaration in
            switch declaration.value {
            case .expression(let value): accepts(value, context, resolving: path)
            case .parameter, .unknown: false
            }
        }
    }
}

// MARK: - Syntax helpers shared by the rules

/// The branches of a ternary, `if` or `switch` expression, or nil when `expr` doesn't branch. A branch
/// that isn't a single expression (or a missing `else`) is nil, and no rule accepts it.
func branchExpressions(_ expr: ExprSyntax) -> [ExprSyntax?]? {
    if let ternary = expr.as(TernaryExprSyntax.self) {
        return [ternary.thenExpression, ternary.elseExpression]
    }
    if let sequence = expr.as(SequenceExprSyntax.self) {
        return ternaryBranches(Array(sequence.elements))
    }
    if let ifExpr = expr.as(IfExprSyntax.self) {
        return ifBranches(ifExpr)
    }
    if let switchExpr = expr.as(SwitchExprSyntax.self) {
        let branches: [ExprSyntax?] = switchExpr.cases.map { element in
            guard case .switchCase(let switchCase) = element else { return nil }
            return singleExpression(switchCase.statements)
        }
        return branches.isEmpty ? [nil] : branches
    }
    return nil
}

/// The parser leaves operators unfolded: `c ? a : b` is the sequence `[c, ? a :, b]`. The ternary binds
/// loosest, so its else branch is the rest of the sequence.
private func ternaryBranches(_ elements: [ExprSyntax]) -> [ExprSyntax?]? {
    guard let index = elements.firstIndex(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) else { return nil }
    let then = elements[index].cast(UnresolvedTernaryExprSyntax.self).thenExpression
    let rest = Array(elements[(index + 1)...])
    if rest.count == 1 { return [then, rest[0]] }
    return [then] + (ternaryBranches(rest) ?? [nil])
}

private func ifBranches(_ node: IfExprSyntax) -> [ExprSyntax?] {
    let body = singleExpression(node.body.statements)
    switch node.elseBody {
    case .ifExpr(let next)?: return [body] + ifBranches(next)
    case .codeBlock(let block)?: return [body, singleExpression(block.statements)]
    case nil: return [body, nil]
    }
}

/// The source text of a node without any trivia, i.e. whitespace- and comment-free.
func compactText(_ node: some SyntaxProtocol) -> String {
    node.tokens(viewMode: .sourceAccurate).map(\.text).joined()
}

/// Strips parentheses, `try` and `await`.
func unwrapped(_ expr: ExprSyntax) -> ExprSyntax {
    var expr = expr
    while true {
        if let tuple = expr.as(TupleExprSyntax.self), tuple.elements.count == 1, let only = tuple.elements.first, only.label == nil {
            expr = only.expression
        } else if let tryExpr = expr.as(TryExprSyntax.self) {
            expr = tryExpr.expression
        } else if let awaitExpr = expr.as(AwaitExprSyntax.self) {
            expr = awaitExpr.expression
        } else {
            return expr
        }
    }
}

/// The name an identifier or `self.x` refers to.
func referencedName(_ expr: ExprSyntax) -> String? {
    if let ref = expr.as(DeclReferenceExprSyntax.self), ref.argumentNames == nil, ref.baseName.tokenKind != .keyword(.self) {
        return bareName(ref.baseName.text)
    }
    if let member = expr.as(MemberAccessExprSyntax.self),
       let base = member.base?.as(DeclReferenceExprSyntax.self), base.baseName.tokenKind == .keyword(.self),
       member.declName.argumentNames == nil {
        return bareName(member.declName.baseName.text)
    }
    return nil
}

/// The name of the type whose initializer call roots a call/member chain, e.g. `RoundedRectangle`
/// for `RoundedRectangle(cornerRadius: r).fill(c)`. Nil when the chain isn't rooted in a call.
func rootCallName(_ expr: ExprSyntax) -> String? {
    var current = expr
    while true {
        if let call = current.as(FunctionCallExprSyntax.self) {
            let callee = withoutGenerics(call.calledExpression)
            if let ref = callee.as(DeclReferenceExprSyntax.self) { return ref.baseName.text }
            guard let base = callee.as(MemberAccessExprSyntax.self)?.base else { return nil }
            current = base
        } else if let base = current.as(MemberAccessExprSyntax.self)?.base {
            current = base
        } else {
            return nil
        }
    }
}

private func withoutGenerics(_ expr: ExprSyntax) -> ExprSyntax {
    expr.as(GenericSpecializationExprSyntax.self)?.expression ?? expr
}

extension FunctionCallExprSyntax {
    /// The callee's final name: `VStack` in `VStack(…)`, `padding` in `x.padding(…)` and `.padding(…)`.
    var calleeName: String? {
        let callee = withoutGenerics(calledExpression)
        if let ref = callee.as(DeclReferenceExprSyntax.self) { return ref.baseName.text }
        return callee.as(MemberAccessExprSyntax.self)?.declName.baseName.text
    }

    /// The first argument without a label.
    var firstUnlabeled: LabeledExprSyntax? {
        arguments.first { $0.label == nil }
    }
}
