import SwiftSyntax

/// `accepted(expr)`, which decides both the use rule and the declaration rule (spec §5.2).
struct Acceptance {
    let registry: Set<String>
    let rules: Rules
    /// Declarations across `contextFiles`, so indirection through another file is resolved.
    let names: NameTable

    func accepts(_ expr: ExprSyntax, _ context: ValueContext) -> Bool {
        accepts(expr, context, resolving: [])
    }

    /// `resolving` holds the names on the current resolution path, so a cycle is not accepted.
    private func accepts(_ expr: ExprSyntax, _ context: ValueContext, resolving: Set<String>) -> Bool {
        let expr = unwrapped(expr)
        // 1. a registry symbol; 2. an allowed literal for the category.
        let text = withoutModule(compactText(expr))
        if registry.contains(text) || context.literals.contains(text) { return true }
        // 3. a name (`x`, `self.x`, `Self.x`, `Type.x`, `a.b.x`), judged by its declarations in `contextFiles`.
        if let name = referencedName(expr, rawTypes: rules.rawTypes) {
            return resolves(name, context, resolving: resolving)
        }
        // 4. a ternary, `if` or `switch` expression whose every branch is accepted.
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map { accepts($0, context, resolving: resolving) } ?? false }
        }
        // Length positions: `EdgeInsets(…)` / `.init(…)` built from accepted values.
        if context.acceptsInsets, let call = expr.as(FunctionCallExprSyntax.self), isInsetsConstructor(call) {
            return call.arguments.allSatisfy { accepts($0.expression, context, resolving: resolving) }
        }
        // 5. colour arguments skip shapes and views built by a chain of calls; their inner calls are
        //    checked by their own rules (gradients' colours by theirs).
        if context.skipsShapeRoots, let root = rootCallName(expr), root.first?.isUppercase == true, !rules.rawTypes.contains(root) {
            return true
        }
        return false
    }

    private func resolves(_ name: String, _ context: ValueContext, resolving: Set<String>) -> Bool {
        // `$0` is a closure parameter; a name already being resolved is a cycle.
        guard !name.hasPrefix("$"), !resolving.contains(name) else { return false }
        let declarations = names.declarations(of: name)
        // Declared nowhere in `contextFiles`: a runtime value such as a `GeometryProxy` member.
        if declarations.isEmpty { return true }
        let path = resolving.union([name])
        return declarations.allSatisfy { declaration in
            switch declaration.value {
            case .expressions(let values): values.allSatisfy { accepts($0, context, resolving: path) }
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

/// The names of a pure name chain (`a`, `a.b.c`, `self.x`, `SwiftUI.Color.red`), or nil for anything
/// with a call, subscript or implicit member in it.
func nameChain(_ expr: ExprSyntax) -> [String]? {
    if let ref = expr.as(DeclReferenceExprSyntax.self), ref.argumentNames == nil {
        return [bareName(ref.baseName.text)]
    }
    guard let member = expr.as(MemberAccessExprSyntax.self), member.declName.argumentNames == nil,
          let base = member.base, let chain = nameChain(base) else { return nil }
    return chain + [bareName(member.declName.baseName.text)]
}

/// The name a name chain resolves by: its final name. Chains rooted in a raw type (`Color.red`) or the
/// generated `DS` namespace aren't names; only the registry and the allowed literals accept them.
func referencedName(_ expr: ExprSyntax, rawTypes: Set<String>) -> String? {
    guard var chain = nameChain(expr) else { return nil }
    if chain.count > 1, frameworkModules.contains(chain[0]) { chain.removeFirst() }
    guard let first = chain.first, let last = chain.last else { return nil }
    if chain.count == 1 { return ["self", "Self"].contains(first) ? nil : last }
    return rawTypes.contains(first) || first == "DS" ? nil : last
}

/// The type a call constructs: `X` for `X(…)`, `SwiftUI.X(…)` and `X.init(…)`. Nil for other calls.
func constructedType(_ call: FunctionCallExprSyntax) -> String? {
    let callee = withoutGenerics(call.calledExpression)
    if let ref = callee.as(DeclReferenceExprSyntax.self) { return ref.baseName.text }
    guard let member = callee.as(MemberAccessExprSyntax.self), let base = member.base,
          let chain = nameChain(base) else { return nil }
    let name = member.declName.baseName.text
    if name == "init" { return withoutModule(chain.joined(separator: ".")) }
    return chain.count == 1 && frameworkModules.contains(chain[0]) ? name : nil
}

/// `EdgeInsets(…)`, `EdgeInsets.init(…)` or, in a length position, `.init(…)`.
func isInsetsConstructor(_ call: FunctionCallExprSyntax) -> Bool {
    if constructedType(call) == "EdgeInsets" { return true }
    guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
    return member.base == nil && member.declName.baseName.text == "init"
}

/// The type whose initializer roots a chain made only of calls, e.g. `RoundedRectangle` for
/// `RoundedRectangle(cornerRadius: r).fill(c)`. Nil when a property read (`Palette().accent`) or
/// anything but a call sits in the chain.
func rootCallName(_ expr: ExprSyntax) -> String? {
    var current = expr
    while let call = current.as(FunctionCallExprSyntax.self) {
        if let type = constructedType(call) { return type }
        guard let member = withoutGenerics(call.calledExpression).as(MemberAccessExprSyntax.self), let base = member.base else {
            return nil
        }
        current = base
    }
    return nil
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

    /// Which `rules.json` kinds the callee can be: a bare name can be either (`padding(…)` on implicit
    /// `self`, `VStack(…)`); a member of a type or an implicit member is a call; a member of a value is a modifier.
    var calleeKinds: Set<RuleConfig.Constraint.Kind> {
        guard let member = withoutGenerics(calledExpression).as(MemberAccessExprSyntax.self) else { return [.modifier, .call] }
        guard let base = member.base else { return [.call] }
        let isType = nameChain(base).map { chain in chain.last?.first?.isUppercase == true && chain.last != "Self" } ?? false
        return isType ? [.call] : [.modifier]
    }

    /// The first argument without a label.
    var firstUnlabeled: LabeledExprSyntax? {
        arguments.first { $0.label == nil }
    }
}
