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

/// Rulings F9 and G1: the declarations whose value reaches a constrained argument somewhere in
/// `contextFiles`, computed to a fixed point. A declaration is marked when a name resolving to it is used in a
/// constrained position, appears in the value of a marked declaration (`let x = gap * 2`), is passed as an
/// argument to a marked parameter or memberwise property (`Inner(gap: gap)`), or is assigned to a marked
/// target (`self.gap = spacing`).
func constrainedDeclarations(_ sources: [SourceFile], names: NameTable, rules: Rules) -> Set<Int> {
    let collector = FlowCollector(names: names, rules: rules)
    for source in sources { collector.walk(source.tree) }
    return collector.fixedPoint()
}

/// Pairs each argument of a call with the parameters it can bind to, one per candidate signature that has it.
func matchedArguments(_ call: FunctionCallExprSyntax, _ candidates: [[Parameter]]) -> [(argument: LabeledExprSyntax, parameters: [Parameter])] {
    var unlabeledIndex = 0
    return call.arguments.map { argument in
        let label = argument.label?.text
        let position = unlabeledIndex
        if label == nil { unlabeledIndex += 1 }
        let parameters: [Parameter] = candidates.compactMap { list in
            if let label { return list.first { $0.label == label } }
            let unlabeled = list.filter { $0.label == nil }
            return position < unlabeled.count ? unlabeled[position] : nil
        }
        return (argument, parameters)
    }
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
        for rule in constrainedArguments(of: node, implicitType: implicitType, rules: rules, names: context.names) {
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
    /// Ruling H1 (with J10): a UIKit property in rules.json `assignments`, also through a compound assignment
    /// (`constant += 16`) or a member write (`contentInset.bottom = 20`), takes a value like a modifier argument.
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        guard elements.count >= 3, isAssignment(elements[1]) else { return .visitChildren }
        // `t *= v` and `t /= v` scale the runtime target, like `t * v` (K7).
        if let op = elements[1].as(BinaryOperatorExprSyntax.self), ["*=", "/="].contains(op.operator.text) { return .visitChildren }
        let assigned = Array(elements[2...])
        let values = assignedValues(assigned)
        if let target = assignedName(elements[0]), target.count > 5, target.hasSuffix("Color") {
            let allowed = rules.implicitMembersAllowed(forParameter: "UIColor") ?? []
            values.filter { acceptance.isRawImplicitMember($0, allowed: allowed, types: ["UIColor"]) }.forEach(report)
        }
        var reportedByF2 = false
        if let resolution = context.names.resolve(elements[0], rawTypes: rules.rawTypes), !resolution.candidates.isEmpty,
           resolution.candidates.allSatisfy(\.isVariable) {
            let targets = resolution.candidates.map {
                Parameter(label: nil, type: $0.annotation, declaration: $0.id, owner: nil, name: resolution.name)
            }
            if targets.allSatisfy(isChecked) {
                let types = Set(targets.compactMap(\.type))
                let raw = values.flatMap { rawValues($0, types: types) }
                raw.forEach(report)
                reportedByF2 = !raw.isEmpty
            }
        }
        // H1 is skipped when F2 already reported a value of this assignment (J7).
        if !reportedByF2, let category = rules.assignmentCategory(forTarget: elements[0]),
           !acceptance.acceptsOperation(assigned, rules.context(for: category)) {
            if assigned.count == 1 { report(assigned[0]) } else { report(node) }
        }
        return .visitChildren
    }

    /// Ruling R2: an argument to a parameter or memberwise property in `contextFiles` declared with a raw
    /// type (`Card(padding: 13)` for `struct Card { let padding: CGFloat }`). Every candidate that has the
    /// parameter must declare a checked type; mixed overloads are left alone.
    private func checkCallSite(_ call: FunctionCallExprSyntax, type: String?) {
        let candidates = context.names.parameterLists(for: call, type: type)
        guard !candidates.isEmpty else { return }
        for (argument, matched) in matchedArguments(call, candidates) where !matched.isEmpty && matched.allSatisfy(isChecked) {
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
        return isMarked(parameter, context.constrained, context.names)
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
        let plain = rules.context(for: rule.category, label: rule.label)
        let valueContext = rule.components.map(plain.judging) ?? plain
        let ignored = Set(rule.ignore ?? [])
        return selectedArguments(rule, in: call).filter { !isIgnored($0.expression, ignored) }.flatMap { argument -> [ExprSyntax] in
            let value = argument.expression
            // `.concentric`, `.fixed(…)`: enum-like values of `Edge.Corner.Style` pass, branch by branch (J8).
            if rule.enumLike == true {
                return branchLeaves(value).filter { !isEnumLike($0) && !acceptance.accepts($0, valueContext) }
            }
            // `CGSize(width:height:)`: each component is judged (`RectangleCornerInsets`, positional offsets).
            if let components = rule.components, let size = unwrapped(value).as(FunctionCallExprSyntax.self),
               isGeometryConstructor(size) {
                return size.arguments.filter { components.contains($0.label?.text ?? "") }.map(\.expression)
                    .filter { !acceptance.accepts($0, valueContext) }
            }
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

/// Whether a parameter, or the property of its name in the type it initializes, is marked (F9).
private func isMarked(_ parameter: Parameter, _ marked: Set<Int>, _ names: NameTable) -> Bool {
    if let declaration = parameter.declaration, marked.contains(declaration) { return true }
    guard let owner = parameter.owner else { return false }
    return names.members(of: owner, named: parameter.name).contains { marked.contains($0.id) }
}

/// Collects the seeds (constrained arguments and UIKit assignments) and the edges of the marking, then
/// propagates it with a worklist (G1, H4). An edge fires once, when the first of its trigger declarations is
/// marked, and marks the names in its values and its target declarations:
/// - an argument, triggered by the parameters (or same-named properties) it can bind to;
/// - an assignment's value, triggered by its target;
/// - `@Environment(\.k) var x`, triggered by `x`, targets `EnvironmentValues.k` (H1).
private final class FlowCollector: SyntaxVisitor {
    let names: NameTable
    let rules: Rules
    private var seeds: [ExprSyntax] = []
    private var edges: [(values: [ExprSyntax], triggers: [Int], targets: [Int])] = []

    init(names: NameTable, rules: Rules) {
        self.names = names
        self.rules = rules
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        let implicitType = contextualType(of: node, rules: rules)
        for rule in constrainedArguments(of: node, implicitType: implicitType, rules: rules, names: names) {
            seeds += selectedArguments(rule, in: node).map(\.expression)
        }
        let candidates = names.parameterLists(for: node, type: implicitType)
        for (argument, parameters) in matchedArguments(node, candidates) where !parameters.isEmpty {
            let triggers = parameters.flatMap { parameter -> [Int] in
                let own = parameter.declaration.map { [$0] } ?? []
                let property = parameter.owner.map { names.members(of: $0, named: parameter.name).map(\.id) } ?? []
                return own + property
            }
            edges.append(([argument.expression], triggers, []))
        }
        // `ForEach(x) { item in … }`, `x.map { item in … }`: a marked closure parameter marks `x` (J11).
        if let (collection, closure) = iteration(node) {
            let parameters = closureParameters(closure).compactMap { names.declarationID(at: $0) }
            if !parameters.isEmpty { edges.append(([collection], parameters, [])) }
        }
        return .visitChildren
    }

    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        guard elements.count >= 3, isAssignment(elements[1]) else { return .visitChildren }
        // Only the assigned value's branches are seeded, never a ternary's condition (K6, L5).
        let values = ternaryValues(Array(elements[2...]))
        if rules.assignmentCategory(forTarget: elements[0]) != nil {
            seeds += values
        }
        if let targets = names.resolve(elements[0], rawTypes: rules.rawTypes)?.candidates, !targets.isEmpty {
            edges.append((values, targets.map(\.id), []))
        }
        return .visitChildren
    }

    override func visit(_ node: VariableDeclSyntax) -> SyntaxVisitorContinueKind {
        if let key = environmentAttribute(node.attributes)?.key {
            let properties = node.bindings.compactMap { names.declarationID(at: $0) }
            let targets = names.members(of: "EnvironmentValues", named: key).map(\.id)
            if !targets.isEmpty { edges.append(([], properties, targets)) }
        }
        return .visitChildren
    }

    func fixedPoint() -> Set<Int> {
        var byTrigger: [Int: [Int]] = [:]
        for (index, edge) in edges.enumerated() {
            for trigger in Set(edge.triggers) { byTrigger[trigger, default: []].append(index) }
        }
        var marked: Set<Int> = []
        var queue: [Int] = []
        var fired: Set<Int> = []
        func markDeclaration(_ id: Int) {
            if marked.insert(id).inserted { queue.append(id) }
        }
        func mark(_ expr: ExprSyntax) {
            let finder = NameChainFinder(root: Syntax(expr))
            finder.walk(expr)
            for chain in finder.chains {
                for declaration in names.resolve(chain, rawTypes: rules.rawTypes)?.candidates ?? [] { markDeclaration(declaration.id) }
            }
        }
        seeds.forEach(mark)
        while let id = queue.popLast() {
            if let declaration = names.declaration(id: id), case .expressions(let values) = declaration.value {
                // A declaration's value carries the marking to the names it is derived from.
                values.forEach(mark)
                // `EnvironmentValues.k { self[Key.self] }` reaches `Key.defaultValue` (H1).
                if declaration.owner == "EnvironmentValues" {
                    for key in values.flatMap(selfTypeReferences) {
                        let type = names.resolveType(key, lexical: []) ?? key
                        names.members(of: type, named: "defaultValue").forEach { markDeclaration($0.id) }
                    }
                }
            }
            for index in byTrigger[id] ?? [] where fired.insert(index).inserted {
                edges[index].values.forEach(mark)
                edges[index].targets.forEach(markDeclaration)
            }
        }
        return marked
    }
}

/// The collection and the closure of an iteration: `ForEach(x) { … }`, or `x.map`, `x.forEach`, `x.compactMap`,
/// `x.flatMap` with a closure.
private func iteration(_ call: FunctionCallExprSyntax) -> (collection: ExprSyntax, closure: ClosureExprSyntax)? {
    let closure = call.trailingClosure ?? call.arguments.last?.expression.as(ClosureExprSyntax.self)
    guard let closure, let name = call.calleeName else { return nil }
    let collection: ExprSyntax
    if name == "ForEach", let data = call.firstUnlabeled?.expression {
        collection = data
    } else if ["map", "forEach", "compactMap", "flatMap"].contains(name),
              let base = call.calledExpression.as(MemberAccessExprSyntax.self)?.base {
        collection = base
    } else {
        return nil
    }
    // Iterating `x.indices` or a range over `x.count` yields positions, not `x`'s values (K6).
    let unwrappedCollection = unwrapped(collection)
    if unwrappedCollection.as(MemberAccessExprSyntax.self)?.declName.baseName.text == "indices" { return nil }
    if let range = unwrappedCollection.as(SequenceExprSyntax.self),
       range.elements.contains(where: { $0.as(BinaryOperatorExprSyntax.self).map { ["..<", "..."].contains($0.operator.text) } ?? false }),
       compactText(range).contains(".count") {
        return nil
    }
    return (collection, closure)
}

/// The parameter nodes a closure declares (`item in`, `(item: T) in`).
private func closureParameters(_ closure: ClosureExprSyntax) -> [Syntax] {
    switch closure.signature?.parameterClause {
    case .simpleInput(let list)?: return list.map { Syntax($0) }
    case .parameterClause(let clause)?: return clause.parameters.map { Syntax($0) }
    case nil: return []
    }
}

/// The types `X` named as `X.self` in an expression (`self[FadeKey.self]`).
private func selfTypeReferences(_ expr: ExprSyntax) -> [String] {
    final class Finder: SyntaxVisitor {
        var types: [String] = []
        override func visit(_ node: MemberAccessExprSyntax) -> SyntaxVisitorContinueKind {
            if node.declName.baseName.tokenKind == .keyword(.self), let base = node.base?.as(DeclReferenceExprSyntax.self) {
                types.append(base.baseName.text)
            }
            return .visitChildren
        }
    }
    let finder = Finder(viewMode: .sourceAccurate)
    finder.walk(expr)
    return finder.types
}

/// The value parts of an unfolded operator sequence: a ternary's `then` branch and, recursively, the rest after
/// it; the whole sequence when there is no ternary. A ternary's condition is never a value (K6, L5).
func ternaryValues(_ elements: [ExprSyntax]) -> [ExprSyntax] {
    guard let index = elements.firstIndex(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) else { return elements }
    return [elements[index].cast(UnresolvedTernaryExprSyntax.self).thenExpression] + ternaryValues(Array(elements[(index + 1)...]))
}

/// The name chains in an expression to mark: each maximal chain within it (`gap`, `self.theme.spacing`,
/// `proxy.size.width`), and the root name of a longer chain, since the value is derived from it (`gaps` in
/// `gaps.first`, `radii` in `radii.map { … }`). A chain is never extended above the expression itself.
private final class NameChainFinder: SyntaxVisitor {
    let root: SyntaxIdentifier
    var chains: [ExprSyntax] = []

    init(root: Syntax) {
        self.root = root.id
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: DeclReferenceExprSyntax) -> SyntaxVisitorContinueKind {
        if let member = node.parent?.as(MemberAccessExprSyntax.self), member.declName.id == node.id { return .skipChildren }
        return addChain(ExprSyntax(node))
    }

    /// `super.inset` marks the superclass's `inset` (M7).
    override func visit(_ node: SuperExprSyntax) -> SyntaxVisitorContinueKind {
        addChain(ExprSyntax(node))
    }

    private func addChain(_ node: ExprSyntax) -> SyntaxVisitorContinueKind {
        var top = node
        while top.id != root, let member = top.parent?.as(MemberAccessExprSyntax.self), member.base?.id == top.id {
            top = ExprSyntax(member)
        }
        chains.append(top)
        // `gaps.first` marks `gaps`; `items.count`, `.isEmpty`, `.indices`, … don't (K8).
        let next = node.parent?.as(MemberAccessExprSyntax.self)?.declName.baseName.text
        if top.id != node.id, !["count", "isEmpty", "indices", "startIndex", "endIndex"].contains(next ?? "") {
            chains.append(ExprSyntax(node))
        }
        return .skipChildren
    }

    // Names are seeded from a branch's values, never from its condition (K6).
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        guard elements.contains(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) else { return .visitChildren }
        walkValues(elements)
        return .skipChildren
    }

    private func walkValues(_ elements: [ExprSyntax]) {
        ternaryValues(elements).forEach { walk($0) }
    }

    override func visit(_ node: TernaryExprSyntax) -> SyntaxVisitorContinueKind {
        walk(node.thenExpression)
        walk(node.elseExpression)
        return .skipChildren
    }

    override func visit(_ node: IfExprSyntax) -> SyntaxVisitorContinueKind {
        walk(node.body)
        if let elseBody = node.elseBody { walk(elseBody) }
        return .skipChildren
    }

    override func visit(_ node: SwitchExprSyntax) -> SyntaxVisitorContinueKind {
        walk(node.cases)
        return .skipChildren
    }
}

/// The rules.json argument rules for a call: by its callee name and kind, or, for an implicit `.init(…)`
/// whose type is known, by that type's name.
/// A call to a method that a type in `contextFiles` declares (`palette.tint(expanded)`) isn't the SwiftUI
/// modifier of that name, so the modifier rule skips it; the call is judged by its results instead (M5).
func constrainedArguments(of call: FunctionCallExprSyntax, implicitType: String?, rules: Rules,
                          names: NameTable) -> [RuleConfig.ArgumentRule] {
    if let implicitType { return rules.arguments(for: simpleName(implicitType), kinds: [.call]) }
    guard let name = call.calleeName else { return [] }
    // `.fixed`, `.flexible` and `.adaptive` are `GridItem.Size` (and `.fixed`, `Edge.Corner.Style`) lengths;
    // `ListItemTint.fixed` takes a colour, and another type's member of the same name is neither.
    if ["fixed", "flexible", "adaptive"].contains(name), let member = call.calledExpression.as(MemberAccessExprSyntax.self) {
        let base = member.base.map { withoutModule(compactText($0)) }
        if name == "fixed", base == "ListItemTint" || (base == nil && standsForListItemTint(call)) {
            return rules.arguments(for: "ListItemTint.fixed", kinds: [.call])
        }
        if let base, !["GridItem.Size", "Edge.Corner.Style", "Corner.Style"].contains(base) { return [] }
    }
    var kinds = call.calleeKinds
    if kinds.contains(.modifier), !rules.arguments(for: name, kinds: [.modifier]).isEmpty, names.callsContextMethod(call) {
        kinds.remove(.modifier)
    }
    return rules.arguments(for: name, kinds: kinds)
}

/// Whether an implicit member builds a `ListItemTint`: an argument of `listItemTint(…)`, or the value of a
/// binding or function declared with that type.
private func standsForListItemTint(_ call: FunctionCallExprSyntax) -> Bool {
    var node = Syntax(call)
    while let parent = node.parent {
        if let outer = parent.as(FunctionCallExprSyntax.self) { return outer.calleeName == "listItemTint" }
        if let binding = parent.as(PatternBindingSyntax.self) {
            return binding.typeAnnotation.map { annotationName($0.type) } == "ListItemTint"
        }
        if let function = parent.as(FunctionDeclSyntax.self) {
            return function.signature.returnClause.map { annotationName($0.type) } == "ListItemTint"
        }
        node = parent
    }
    return false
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
    // `Shape.stroke(…, style:)` and `InsettableShape.strokeBorder(…, style:)` take a `StrokeStyle`.
    if !inArray, let argument = parent.as(LabeledExprSyntax.self), argument.label?.text == "style",
       let outer = argument.parent?.parent?.as(FunctionCallExprSyntax.self), ["stroke", "strokeBorder"].contains(outer.calleeName) {
        return "StrokeStyle"
    }
    // `EdgeInsets.inset(by:edges:)` takes a `RectangleCornerInsets` in the iOS 27 SDK.
    if !inArray, let argument = parent.as(LabeledExprSyntax.self), argument.label?.text == "by",
       let outer = argument.parent?.parent?.as(FunctionCallExprSyntax.self), outer.calleeName == "inset" {
        return "RectangleCornerInsets"
    }
    // SwiftUI's `cornerRadii:` parameters (`UnevenRoundedRectangle(cornerRadii:)`, `.rect(cornerRadii:)`,
    // `Path(roundedRect:cornerRadii:)`, `addRoundedRect(in:cornerRadii:)`) are `RectangleCornerRadii` in the iOS 27 SDK.
    if !inArray, let argument = parent.as(LabeledExprSyntax.self), argument.label?.text == "cornerRadii",
       let outer = argument.parent?.parent?.as(FunctionCallExprSyntax.self),
       ["UnevenRoundedRectangle", "rect", "Path", "addRoundedRect"].contains(outer.calleeName) {
        return "RectangleCornerRadii"
    }
    return nil
}

/// The leaves of a value's ternary, `if` and `switch` branches (the value itself when it doesn't branch).
private func branchLeaves(_ value: ExprSyntax) -> [ExprSyntax] {
    guard let branches = branchExpressions(unwrapped(value)) else { return [value] }
    return branches.compactMap { $0 }.flatMap(branchLeaves)
}

/// An implicit member or implicit member call: `.concentric`, `.concentric(minimum: …)`, `.fixed(…)`.
private func isEnumLike(_ value: ExprSyntax) -> Bool {
    let root = callChainRoot(unwrapped(value)).root
    let member = root.as(MemberAccessExprSyntax.self) ?? root.as(FunctionCallExprSyntax.self)?.calledExpression.as(MemberAccessExprSyntax.self)
    return member.map { $0.base == nil } ?? false
}

/// `=` or a compound assignment operator (`+=`, `-=`, `*=`, `/=`; J10).
func isAssignment(_ element: ExprSyntax) -> Bool {
    if element.is(AssignmentExprSyntax.self) { return true }
    return element.as(BinaryOperatorExprSyntax.self).map { ["+=", "-=", "*=", "/="].contains($0.operator.text) } ?? false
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
func selectedArguments(_ rule: RuleConfig.ArgumentRule, in call: FunctionCallExprSyntax) -> [LabeledExprSyntax] {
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
        // A colour constructor is raw whatever its arguments, unless it bridges an accepted value (G9, G10).
        guard let type = constructedType(node), colorTypes.contains(type), !context.acceptance.isAcceptedBridge(node) else {
            return .visitChildren
        }
        return report(node)
    }

    override func visit(_ node: MemberAccessExprSyntax) -> SyntaxVisitorContinueKind {
        guard let member = rawStaticMember(node, of: colorTypes),
              !context.rules.colorContext.literals.contains(member) else { return .visitChildren }
        // `Color.status(on)` calling a context helper whose results are accepted colours (L6).
        if context.acceptance.isAcceptedHelperCall(node) { return .visitChildren }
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
