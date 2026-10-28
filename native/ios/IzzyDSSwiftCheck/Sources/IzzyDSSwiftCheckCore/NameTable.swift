import SwiftSyntax

/// What one declaration of a name holds, as far as the syntax shows.
enum DeclaredValue {
    /// An initializer, a single-expression getter, or every `return` of a multi-statement getter.
    case expressions([ExprSyntax])
    /// A function or closure parameter: its value comes from the caller.
    case parameter
    /// Anything else: a stored property without an initializer, a getter with a bare `return`,
    /// a tuple-pattern, loop or `case` binding.
    case unknown
}

struct Declaration {
    let value: DeclaredValue
    /// The type annotation's name (`annotationName`), if there is one.
    let annotation: String?
}

/// Every declaration in one file, by name.
struct FileDeclarations {
    let byName: [String: [Declaration]]

    init(_ tree: SourceFileSyntax) {
        let collector = DeclarationCollector()
        collector.walk(tree)
        byName = collector.byName
    }
}

/// Every declaration across `contextFiles`, by name. Names aren't scope-resolved: a rule asks that
/// every declaration of a name qualifies.
struct NameTable {
    private var byName: [String: [Declaration]] = [:]

    init(_ files: [FileDeclarations]) {
        for file in files {
            byName.merge(file.byName) { $0 + $1 }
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
}

private final class DeclarationCollector: SyntaxVisitor {
    var byName: [String: [Declaration]] = [:]

    init() { super.init(viewMode: .sourceAccurate) }

    private func add(_ name: String, _ value: DeclaredValue, _ type: TypeSyntax?) {
        let name = bareName(name)
        guard name != "_" else { return }
        byName[name, default: []].append(Declaration(value: value, annotation: type.map(annotationName)))
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self) {
            add(pattern.identifier.text, bindingValues(node).map(DeclaredValue.expressions) ?? .unknown, node.typeAnnotation?.type)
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
            add(node.identifier.text, .unknown, nil)
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionParameterSyntax) -> SyntaxVisitorContinueKind {
        add((node.secondName ?? node.firstName).text, .parameter, node.type)
        return .visitChildren
    }

    override func visit(_ node: ClosureParameterSyntax) -> SyntaxVisitorContinueKind {
        add((node.secondName ?? node.firstName).text, .parameter, node.type)
        return .visitChildren
    }

    override func visit(_ node: ClosureShorthandParameterSyntax) -> SyntaxVisitorContinueKind {
        add(node.name.text, .parameter, nil)
        return .visitChildren
    }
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
