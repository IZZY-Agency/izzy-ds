import SwiftSyntax

/// What one declaration of a name holds, as far as the syntax shows.
enum DeclaredValue {
    /// An initializer, or a getter that is a single expression.
    case expression(ExprSyntax)
    /// A function or closure parameter: its value comes from the caller.
    case parameter
    /// Anything else: a stored property without an initializer, a multi-statement getter,
    /// a tuple-pattern, loop or `case` binding.
    case unknown
}

struct Declaration {
    let value: DeclaredValue
    /// The type annotation's text with `?`/`!` and attributes removed, if there is one.
    let annotation: String?
}

/// Every declaration in one file, by name. Names aren't scope-resolved: acceptance asks that
/// every declaration of a name qualifies.
struct FileDeclarations {
    let byName: [String: [Declaration]]

    init(_ tree: SourceFileSyntax) {
        let collector = DeclarationCollector()
        collector.walk(tree)
        byName = collector.byName
    }
}

/// The type annotations of every declaration across `contextFiles`, by name (the Text rule's view).
struct NameTable {
    private var annotations: [String: [String?]] = [:]

    init(_ files: [FileDeclarations]) {
        for file in files {
            for (name, declarations) in file.byName {
                annotations[name, default: []] += declarations.map(\.annotation)
            }
        }
    }

    /// True when `name` is declared, and only ever with one of `types` as its annotation.
    func isDeclared(_ name: String, onlyAs types: Set<String>) -> Bool {
        guard let found = annotations[name], !found.isEmpty else { return false }
        return found.allSatisfy { $0.map(types.contains) ?? false }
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
            add(pattern.identifier.text, bindingValue(node), node.typeAnnotation?.type)
        }
        return .visitChildren
    }

    override func visit(_ node: OptionalBindingConditionSyntax) -> SyntaxVisitorContinueKind {
        // `if let x` shorthand rebinds the outer `x`, so it adds nothing new.
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self), let value = node.initializer?.value {
            add(pattern.identifier.text, .expression(value), node.typeAnnotation?.type)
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

/// An initializer, else a single-expression getter, else unknown.
private func bindingValue(_ binding: PatternBindingSyntax) -> DeclaredValue {
    if let value = binding.initializer?.value { return .expression(value) }
    switch binding.accessorBlock?.accessors {
    case .getter(let items)?:
        return singleExpression(items).map(DeclaredValue.expression) ?? .unknown
    case .accessors(let accessors)?:
        let getter = accessors.first { $0.accessorSpecifier.tokenKind == .keyword(.get) }
        return getter?.body.flatMap { singleExpression($0.statements) }.map(DeclaredValue.expression) ?? .unknown
    case nil:
        return .unknown
    }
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

/// A type's name with `?`/`!` and attributes such as `inout` stripped, and no whitespace.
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
            return compactText(type)
        }
    }
}

/// An identifier without backticks.
func bareName(_ text: String) -> String {
    text.hasPrefix("`") && text.hasSuffix("`") && text.count > 1 ? String(text.dropFirst().dropLast()) : text
}
