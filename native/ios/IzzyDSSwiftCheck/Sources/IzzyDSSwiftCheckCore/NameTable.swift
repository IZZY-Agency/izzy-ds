import SwiftSyntax

/// What one declaration of a name holds, as far as the syntax shows.
enum DeclaredValue {
    /// An initializer, a single-expression getter, or every `return` of a multi-statement getter.
    case expressions([ExprSyntax])
    /// A value only known at run time (ruling R1): a function, closure or init parameter, a stored property
    /// without an initializer, a `for`, `case` or tuple binding, or a getter whose result can't be read.
    /// Raw values passed to parameters and memberwise properties are checked at the call site (R2).
    case runtime
}

struct Declaration {
    /// Unique across the run, so resolution can tell a declaration being judged from its namesakes.
    let id: Int
    let value: DeclaredValue
    /// The type annotation's name (`annotationName`), if there is one.
    let annotation: String?
    /// Declared as a view (`some View`, `AnyView`, `@ViewBuilder`), not a colour.
    let isView: Bool
}

/// A parameter of a function or initializer, or a memberwise property: its argument label and type.
struct Parameter {
    /// Nil for an unlabeled (`_`) parameter.
    let label: String?
    let type: String?
}

/// Every declaration and signature in one file.
struct FileDeclarations {
    fileprivate let names: [(name: String, value: DeclaredValue, annotation: String?, isView: Bool)]
    fileprivate let functions: [String: [[Parameter]]]
    fileprivate let initializers: [String: [[Parameter]]]

    init(_ tree: SourceFileSyntax) {
        let collector = DeclarationCollector()
        collector.walk(tree)
        names = collector.names
        functions = collector.functions
        initializers = collector.initializers
    }
}

/// Every declaration across `contextFiles`, by name, and the signatures calls resolve to. Names aren't
/// scope-resolved: a rule asks that every declaration of a name qualifies.
struct NameTable {
    private var byName: [String: [Declaration]] = [:]
    /// Function parameter lists by function name.
    private var functions: [String: [[Parameter]]] = [:]
    /// Explicit initializer parameter lists, plus a struct's memberwise properties, by type name.
    private var initializers: [String: [[Parameter]]] = [:]

    init(_ files: [FileDeclarations]) {
        var id = 0
        for file in files {
            for entry in file.names {
                byName[entry.name, default: []].append(
                    Declaration(id: id, value: entry.value, annotation: entry.annotation, isView: entry.isView))
                id += 1
            }
            functions.merge(file.functions) { $0 + $1 }
            initializers.merge(file.initializers) { $0 + $1 }
        }
    }

    func declarations(of name: String) -> [Declaration] {
        byName[name] ?? []
    }

    /// True when `name` is declared, and only ever with one of `types` as its annotation.
    func isDeclared(_ name: String, onlyAs types: Set<String>) -> Bool {
        let found = declarations(of: name)
        return !found.isEmpty && found.allSatisfy { $0.annotation.map(types.contains) ?? false }
    }

    /// The candidate parameter lists of a call: the initializers of a type declared in `contextFiles`
    /// (`Card(…)`, `Card.init(…)`), or the functions with the callee's name.
    func parameterLists(for call: FunctionCallExprSyntax) -> [[Parameter]] {
        if let type = initializedType(call) { return initializers[type] ?? [] }
        return call.calleeName.flatMap { functions[$0] } ?? []
    }
}

private final class DeclarationCollector: SyntaxVisitor {
    var names: [(name: String, value: DeclaredValue, annotation: String?, isView: Bool)] = []
    var functions: [String: [[Parameter]]] = [:]
    var initializers: [String: [[Parameter]]] = [:]

    init() { super.init(viewMode: .sourceAccurate) }

    private func add(_ name: String, _ value: DeclaredValue, _ type: TypeSyntax?, isView: Bool = false) {
        let name = bareName(name)
        guard name != "_" else { return }
        names.append((name, value, type.map(annotationName), isView))
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self) {
            let attributes = node.parent?.parent?.as(VariableDeclSyntax.self).map { compactText($0.attributes) } ?? ""
            let isView = node.typeAnnotation.map { isViewType($0.type) } == true || attributes.contains("@ViewBuilder")
            add(pattern.identifier.text, bindingValues(node).map(DeclaredValue.expressions) ?? .runtime, node.typeAnnotation?.type,
                isView: isView)
        }
        return .visitChildren
    }

    override func visit(_ node: OptionalBindingConditionSyntax) -> SyntaxVisitorContinueKind {
        // `if let x` shorthand rebinds the outer `x`, so it adds nothing new.
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self), let value = node.initializer?.value {
            add(pattern.identifier.text, .expressions([value]), node.typeAnnotation?.type)
        }
        return .visitChildren
    }

    /// Names bound anywhere else: tuple patterns, `for` loops, `case let`, `catch let`.
    override func visit(_ node: IdentifierPatternSyntax) -> SyntaxVisitorContinueKind {
        if node.parent?.is(PatternBindingSyntax.self) != true, node.parent?.is(OptionalBindingConditionSyntax.self) != true {
            add(node.identifier.text, .runtime, nil)
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionParameterSyntax) -> SyntaxVisitorContinueKind {
        add((node.secondName ?? node.firstName).text, .runtime, node.type)
        return .visitChildren
    }

    override func visit(_ node: ClosureParameterSyntax) -> SyntaxVisitorContinueKind {
        add((node.secondName ?? node.firstName).text, .runtime, node.type)
        return .visitChildren
    }

    override func visit(_ node: ClosureShorthandParameterSyntax) -> SyntaxVisitorContinueKind {
        add(node.name.text, .runtime, nil)
        return .visitChildren
    }

    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind {
        functions[bareName(node.name.text), default: []].append(parameters(node.signature.parameterClause))
        return .visitChildren
    }

    override func visit(_ node: InitializerDeclSyntax) -> SyntaxVisitorContinueKind {
        if let type = enclosingTypeName(Syntax(node)) {
            initializers[type, default: []].append(parameters(node.signature.parameterClause))
        }
        return .visitChildren
    }

    /// A struct's memberwise initializer takes its stored properties, except `let`s that have a value.
    override func visit(_ node: StructDeclSyntax) -> SyntaxVisitorContinueKind {
        var memberwise: [Parameter] = []
        for member in node.memberBlock.members {
            guard let variable = member.decl.as(VariableDeclSyntax.self),
                  !variable.modifiers.contains(where: { ["static", "class"].contains($0.name.text) }) else { continue }
            let isLet = variable.bindingSpecifier.tokenKind == .keyword(.let)
            for binding in variable.bindings {
                guard let pattern = binding.pattern.as(IdentifierPatternSyntax.self), isStored(binding),
                      !(isLet && binding.initializer != nil) else { continue }
                memberwise.append(Parameter(label: bareName(pattern.identifier.text), type: binding.typeAnnotation.map { annotationName($0.type) }))
            }
        }
        initializers[bareName(node.name.text), default: []].append(memberwise)
        return .visitChildren
    }
}

private func parameters(_ clause: FunctionParameterClauseSyntax) -> [Parameter] {
    clause.parameters.map { parameter in
        let label = bareName(parameter.firstName.text)
        return Parameter(label: label == "_" ? nil : label, type: annotationName(parameter.type))
    }
}

/// A binding without a getter: plain storage, possibly with `willSet`/`didSet` observers.
private func isStored(_ binding: PatternBindingSyntax) -> Bool {
    switch binding.accessorBlock?.accessors {
    case nil: return true
    case .getter?: return false
    case .accessors(let accessors)?:
        return accessors.allSatisfy { [.keyword(.willSet), .keyword(.didSet)].contains($0.accessorSpecifier.tokenKind) }
    }
}

/// The simple name of the type or extension a declaration sits in.
private func enclosingTypeName(_ node: Syntax) -> String? {
    var current = node.parent
    while let ancestor = current {
        switch ancestor.as(SyntaxEnum.self) {
        case .structDecl(let decl): return bareName(decl.name.text)
        case .classDecl(let decl): return bareName(decl.name.text)
        case .enumDecl(let decl): return bareName(decl.name.text)
        case .actorDecl(let decl): return bareName(decl.name.text)
        case .extensionDecl(let decl): return compactText(decl.extendedType).split(separator: ".").last.map(String.init)
        default: current = ancestor.parent
        }
    }
    return nil
}

/// `some View`, `any View`, `AnyView` (with or without `SwiftUI.`).
private func isViewType(_ type: TypeSyntax) -> Bool {
    if let opaque = type.as(SomeOrAnyTypeSyntax.self) { return withoutModule(compactText(opaque.constraint)) == "View" }
    return annotationName(type) == "AnyView"
}

/// What a binding holds: its initializer, else its getter's single expression or every `return`.
/// Nil when that can't be read from the syntax.
func bindingValues(_ binding: PatternBindingSyntax) -> [ExprSyntax]? {
    if let value = binding.initializer?.value { return [value] }
    switch binding.accessorBlock?.accessors {
    case .getter(let items)?:
        return getterValues(items)
    case .accessors(let accessors)?:
        let getter = accessors.first { $0.accessorSpecifier.tokenKind == .keyword(.get) }
        return getter?.body.flatMap { getterValues($0.statements) }
    case nil:
        return nil
    }
}

private func getterValues(_ items: CodeBlockItemListSyntax) -> [ExprSyntax]? {
    if let single = singleExpression(items) { return [single] }
    let collector = ReturnCollector()
    collector.walk(items)
    return collector.bare || collector.values.isEmpty ? nil : collector.values
}

/// The `return`s of a getter body, not counting those inside closures or nested declarations.
private final class ReturnCollector: SyntaxVisitor {
    var values: [ExprSyntax] = []
    var bare = false

    init() { super.init(viewMode: .sourceAccurate) }

    override func visit(_ node: ReturnStmtSyntax) -> SyntaxVisitorContinueKind {
        if let value = node.expression { values.append(value) } else { bare = true }
        return .skipChildren
    }

    override func visit(_ node: ClosureExprSyntax) -> SyntaxVisitorContinueKind { .skipChildren }
    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind { .skipChildren }
    override func visit(_ node: AccessorBlockSyntax) -> SyntaxVisitorContinueKind { .skipChildren }
}

/// The expression of a block that is exactly one expression or `return <expression>`.
func singleExpression(_ items: CodeBlockItemListSyntax) -> ExprSyntax? {
    guard items.count == 1, let item = items.first?.item else { return nil }
    switch item {
    case .expr(let expr):
        return expr
    case .stmt(let stmt):
        if let expr = stmt.as(ExpressionStmtSyntax.self)?.expression { return expr }
        return stmt.as(ReturnStmtSyntax.self)?.expression
    case .decl:
        return nil
    }
}

/// A type's name with `?`/`!`, attributes such as `inout`, a `SwiftUI.`/`UIKit.` prefix and whitespace removed.
func annotationName(_ type: TypeSyntax) -> String {
    var type = type
    while true {
        if let optional = type.as(OptionalTypeSyntax.self) {
            type = optional.wrappedType
        } else if let unwrapped = type.as(ImplicitlyUnwrappedOptionalTypeSyntax.self) {
            type = unwrapped.wrappedType
        } else if let attributed = type.as(AttributedTypeSyntax.self) {
            type = attributed.baseType
        } else {
            return withoutModule(compactText(type))
        }
    }
}

/// An identifier without backticks.
func bareName(_ text: String) -> String {
    text.hasPrefix("`") && text.hasSuffix("`") && text.count > 1 ? String(text.dropFirst().dropLast()) : text
}

/// The frameworks whose prefix (`SwiftUI.Color`) names the same type as the bare name.
let frameworkModules: Set<String> = ["SwiftUI", "UIKit"]

/// `Color.red` for `SwiftUI.Color.red`.
func withoutModule(_ text: String) -> String {
    for module in frameworkModules where text.hasPrefix(module + ".") {
        return String(text.dropFirst(module.count + 1))
    }
    return text
}
