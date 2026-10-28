import SwiftSyntax

/// A finding with the source range of its node, so a later pass can tell what is already reported.
typealias CoveredFinding = (finding: Finding, range: Range<AbsolutePosition>)

func range(of node: some SyntaxProtocol) -> Range<AbsolutePosition> {
    node.positionAfterSkippingLeadingTrivia..<node.endPositionBeforeTrailingTrivia
}

func registryOnlyMessage(_ snippet: String) -> String {
    "\"\(snippet)\" isn't an izzy-ds token; use a Color.ds / Font.ds / DS symbol (spec §5.2)"
}

/// Parameter types whose numbers are design values only when the parameter reaches a constrained position (F9).
private let numericTypes: Set<String> = ["CGFloat", "Double"]

/// `ios/registry-only` (spec §5.2 use rule):
/// - a constrained argument (rules.json) that isn't accepted;
/// - a raw value written to a parameter or property declared with a raw type: a call-site argument (R2),
///   a parameter's default value (F1), or an assignment (F2), element by element for arrays (F3);
/// - a UIKit colour property assigned a raw implicit member (R5, F4).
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

/// Ruling F9: the declarations whose value reaches a constrained argument somewhere in `contextFiles`,
/// directly or through a declaration derived from it (`let x = gap * 2; .padding(x)` marks `x` and `gap`).
func constrainedDeclarations(_ sources: [SourceFile], names: NameTable, rules: Rules) -> Set<Int> {
    let collector = ConstrainedUseCollector(names: names, rules: rules)
    for source in sources { collector.walk(source.tree) }
    return collector.marked
}

private final class UseRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [CoveredFinding] = []
    private var reported: Set<Range<AbsolutePosition>> = []

    private var acceptance: Acceptance { context.acceptance }
    private var rules: Rules { context.rules }

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    private func report(_ value: some SyntaxProtocol) {
        // A value can be reached twice, e.g. a `Gradient.Stop` colour inside a gradient's `stops:`.
        guard reported.insert(range(of: value)).inserted else { return }
        findings.append((context.source.finding("ios/registry-only", at: value, message: registryOnlyMessage), range(of: value)))
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        let implicitType = contextualType(of: node, rules: rules)
        for rule in constrainedArguments(of: node, implicitType: implicitType, rules: rules) {
            violations(rule, in: node).forEach(report)
        }
        checkCallSite(node, type: implicitType)
        return .visitChildren
    }

    /// Ruling F1: a parameter's default value is checked like an argument passed to it.
    override func visit(_ node: FunctionParameterSyntax) -> SyntaxVisitorContinueKind {
        if let value = node.defaultValue?.value, let parameter = context.names.parameter(at: node), isChecked(parameter),
           let type = parameter.type {
            rawValues(value, types: [type]).forEach(report)
        }
        return .visitChildren
    }

    /// Ruling F2: `self.pad = 13`, `ink = .red`, where the target is a variable declared with a raw type.
    /// Ruling R5 (with F4): `view.tintColor = .red`, `label.textColor = flag ? .red : .blue`.
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        guard elements.count >= 3, elements[1].is(AssignmentExprSyntax.self) else { return .visitChildren }
        let values = assignedValues(Array(elements[2...]))
        if let target = assignedName(elements[0]), target.count > 5, target.hasSuffix("Color") {
            let allowed = rules.implicitMembersAllowed(forParameter: "UIColor") ?? []
            values.filter { acceptance.isRawImplicitMember($0, allowed: allowed) }.forEach(report)
        }
        if let resolution = context.names.resolve(elements[0], rawTypes: rules.rawTypes), !resolution.candidates.isEmpty,
           resolution.candidates.allSatisfy(\.isVariable) {
            let targets = resolution.candidates.map {
                Parameter(label: nil, type: $0.annotation, declaration: $0.id, owner: nil, name: resolution.name)
            }
            if targets.allSatisfy(isChecked) {
                let types = Set(targets.compactMap(\.type))
                values.flatMap { rawValues($0, types: types) }.forEach(report)
            }
        }
        return .visitChildren
    }

    /// Ruling R2: an argument to a parameter or memberwise property in `contextFiles` declared with a raw
    /// type (`Card(padding: 13)` for `struct Card { let padding: CGFloat }`). Every candidate that has the
    /// parameter must declare a checked type; mixed overloads are left alone.
    private func checkCallSite(_ call: FunctionCallExprSyntax, type: String?) {
        let candidates = context.names.parameterLists(for: call, type: type)
        guard !candidates.isEmpty else { return }
        var unlabeledIndex = 0
        for argument in call.arguments {
            let label = argument.label?.text
            let position = unlabeledIndex
            if label == nil { unlabeledIndex += 1 }
            let matched: [Parameter] = candidates.compactMap { parameters in
                if let label { return parameters.first { $0.label == label } }
                let unlabeled = parameters.filter { $0.label == nil }
                return position < unlabeled.count ? unlabeled[position] : nil
            }
            guard !matched.isEmpty, matched.allSatisfy(isChecked) else { continue }
            rawValues(argument.expression, types: Set(matched.compactMap(\.type))).forEach(report)
        }
    }

    /// Whether values written to a parameter or property are checked: its type (or array element type) is in
    /// `rawParameterTypes`, and a number type only when the parameter, or the property of its name in the
    /// declaring type, reaches a constrained position (ruling F9).
    private func isChecked(_ parameter: Parameter) -> Bool {
        guard let type = parameter.type else { return false }
        let base = arrayElement(type) ?? type
        guard rules.rawParameterTypes.contains(base) else { return false }
        guard numericTypes.contains(base) else { return true }
        var declarations = parameter.declaration.map { [$0] } ?? []
        if let owner = parameter.owner { declarations += context.names.members(of: owner, named: parameter.name).map(\.id) }
        return declarations.contains(where: context.constrained.contains)
    }

    /// The raw values in what is written to a parameter or property of one of `types`. For an array type
    /// (`[Color]`, `Array<Color>`), each element of an array literal is checked (ruling F3).
    private func rawValues(_ value: ExprSyntax, types: Set<String>) -> [ExprSyntax] {
        let elementTypes = types.map(arrayElement)
        if !elementTypes.isEmpty, elementTypes.allSatisfy({ $0 != nil }) {
            let elementSet = Set(elementTypes.compactMap { $0 })
            return arrayElements(value).filter { acceptance.isRawArgument($0, types: elementSet) }
        }
        guard elementTypes.allSatisfy({ $0 == nil }) else { return [] }
        return acceptance.isRawArgument(value, types: types) ? [value] : []
    }

    /// What a rule finds unaccepted in a call: arguments, array elements, or elements' `label:` arguments.
    private func violations(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [ExprSyntax] {
        let valueContext = rules.context(for: rule.category)
        let ignored = Set(rule.ignore ?? [])
        return selectedArguments(rule, in: call).filter { !isIgnored($0.expression, ignored) }.flatMap { argument -> [ExprSyntax] in
            let value = argument.expression
            guard rule.elements == true || rule.elementLabel != nil else {
                return acceptance.accepts(value, valueContext) ? [] : [value]
            }
            guard let array = unwrapped(value).as(ArrayExprSyntax.self) else {
                // `colors: palette` is judged as a whole; `stops: myStops` through the stops it resolves to.
                guard let label = rule.elementLabel else { return acceptance.accepts(value, valueContext) ? [] : [value] }
                return acceptance.acceptsElementArguments(value, label: label, valueContext) ? [] : [value]
            }
            return array.elements.map(\.expression).flatMap { element -> [ExprSyntax] in
                guard let label = rule.elementLabel else { return acceptance.accepts(element, valueContext) ? [] : [element] }
                if let inner = unwrapped(element).as(FunctionCallExprSyntax.self)?.arguments.first(where: { $0.label?.text == label }) {
                    return acceptance.accepts(inner.expression, valueContext) ? [] : [inner.expression]
                }
                return acceptance.acceptsElement(element, label: label, valueContext) ? [] : [element]
            }
        }
    }
}

private final class ConstrainedUseCollector: SyntaxVisitor {
    let names: NameTable
    let rules: Rules
    var marked: Set<Int> = []

    init(names: NameTable, rules: Rules) {
        self.names = names
        self.rules = rules
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        for rule in constrainedArguments(of: node, implicitType: contextualType(of: node, rules: rules), rules: rules) {
            for argument in selectedArguments(rule, in: node) { mark(argument.expression) }
        }
        return .visitChildren
    }

    private func mark(_ expr: ExprSyntax) {
        let finder = NameChainFinder()
        finder.walk(expr)
        for chain in finder.chains {
            for declaration in names.resolve(chain, rawTypes: rules.rawTypes)?.candidates ?? [] where marked.insert(declaration.id).inserted {
                if case .expressions(let values) = declaration.value { values.forEach(mark) }
            }
        }
    }
}

/// The maximal name chains in an expression (`gap`, `self.theme.spacing`, `proxy.size.width`).
private final class NameChainFinder: SyntaxVisitor {
    var chains: [ExprSyntax] = []

    init() { super.init(viewMode: .sourceAccurate) }

    override func visit(_ node: DeclReferenceExprSyntax) -> SyntaxVisitorContinueKind {
        if let member = node.parent?.as(MemberAccessExprSyntax.self), member.declName.id == node.id { return .skipChildren }
        var top = ExprSyntax(node)
        while let member = top.parent?.as(MemberAccessExprSyntax.self), member.base?.id == top.id { top = ExprSyntax(member) }
        chains.append(top)
        return .skipChildren
    }
}

/// The rules.json argument rules for a call: by its callee name and kind, or, for an implicit `.init(…)`
/// whose type is known, by that type's name.
private func constrainedArguments(of call: FunctionCallExprSyntax, implicitType: String?, rules: Rules) -> [RuleConfig.ArgumentRule] {
    if let implicitType { return rules.arguments(for: simpleName(implicitType), kinds: [.call]) }
    guard let name = call.calleeName else { return [] }
    return rules.arguments(for: name, kinds: call.calleeKinds)
}

/// The type an implicit `.init(…)` builds, told by where it stands (ruling F5): the annotation of the
/// binding or parameter it initializes (`let card: Row = .init(…)`, `row: Row = .init(…)`, an element of
/// `[Gradient.Stop]`), or a gradient's gradient argument (`.linearGradient(.init(colors: …), …)`, F7).
func contextualType(of call: FunctionCallExprSyntax, rules: Rules) -> String? {
    guard let member = call.calledExpression.as(MemberAccessExprSyntax.self), member.base == nil,
          member.declName.baseName.text == "init" else { return nil }
    var node = Syntax(call)
    var inArray = false
    while let parent = node.parent, parent.is(ArrayElementSyntax.self) || parent.is(ArrayElementListSyntax.self) || parent.is(ArrayExprSyntax.self) {
        inArray = true
        node = parent
    }
    guard let parent = node.parent else { return nil }
    if let clause = parent.as(InitializerClauseSyntax.self) {
        let annotated = clause.parent?.as(PatternBindingSyntax.self)?.typeAnnotation?.type
            ?? clause.parent?.as(FunctionParameterSyntax.self)?.type
        guard let type = annotated.map(annotationName) else { return nil }
        return inArray ? arrayElement(type) : type
    }
    // A gradient form (its rules.json entry checks `colors:`) takes a `Gradient` first or as `gradient:`.
    if !inArray, let argument = parent.as(LabeledExprSyntax.self),
       let outer = argument.parent?.parent?.as(FunctionCallExprSyntax.self), let outerName = outer.calleeName,
       rules.arguments(for: outerName, kinds: [.call]).contains(where: { $0.label == "colors" }),
       argument.label?.text == "gradient" || (argument.label == nil && outer.firstUnlabeled?.id == argument.id) {
        return "Gradient"
    }
    return nil
}

/// The leaf values an assignment's right-hand side (a sequence's operands) can produce: each branch of a
/// ternary, `if` or `switch`, and each operand of an operator chain.
func assignedValues(_ elements: [ExprSyntax]) -> [ExprSyntax] {
    if elements.count == 1 {
        let expr = unwrapped(elements[0])
        if let sequence = expr.as(SequenceExprSyntax.self) { return assignedValues(Array(sequence.elements)) }
        if let branches = branchExpressions(expr) { return branches.compactMap { $0 }.flatMap { assignedValues([$0]) } }
        return [expr]
    }
    if let index = elements.firstIndex(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) {
        let then = elements[index].cast(UnresolvedTernaryExprSyntax.self).thenExpression
        return assignedValues([then]) + assignedValues(Array(elements[(index + 1)...]))
    }
    return elements.filter { !$0.is(BinaryOperatorExprSyntax.self) }.flatMap { assignedValues([$0]) }
}

/// The elements of an array literal, through ternary, `if` and `switch` branches; a non-literal array (a
/// name) yields nothing, since its own declaration is checked.
private func arrayElements(_ value: ExprSyntax) -> [ExprSyntax] {
    let expr = unwrapped(value)
    if let array = expr.as(ArrayExprSyntax.self) { return array.elements.map(\.expression) }
    if let branches = branchExpressions(expr) { return branches.compactMap { $0 }.flatMap(arrayElements) }
    return []
}

/// An argument in a rule's `ignore` list, or a ternary, `if` or `switch` whose every branch is.
private func isIgnored(_ expr: ExprSyntax, _ ignored: Set<String>) -> Bool {
    guard !ignored.isEmpty else { return false }
    let expr = unwrapped(expr)
    if ignored.contains(withoutModule(compactText(expr))) { return true }
    guard let branches = branchExpressions(expr), !branches.isEmpty else { return false }
    return branches.allSatisfy { $0.map { isIgnored($0, ignored) } ?? false }
}

/// The arguments a rule selects in a call.
private func selectedArguments(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [LabeledExprSyntax] {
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
