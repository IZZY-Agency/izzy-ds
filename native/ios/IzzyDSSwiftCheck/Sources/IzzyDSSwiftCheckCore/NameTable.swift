import SwiftSyntax

/// What one declaration of a name holds, as far as the syntax shows.
enum DeclaredValue {
    /// An initializer, a single-expression getter, or every `return` of a multi-statement getter.
    case expressions([ExprSyntax])
    /// A value only known at run time (ruling R1): a function, closure or init parameter, a stored property
    /// without an initializer, a `for`, `case` or tuple binding, or a getter whose result can't be read.
    /// Raw values reaching parameters and properties are checked where they are written (R2, F1, F2).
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
    /// A `let`/`var` binding, as opposed to a parameter or pattern binding.
    let isVariable: Bool
    /// The type whose body (or extension) declares this member, if it is one.
    let owner: String?
    /// For a local or parameter, the node whose subtree can see it: a function, closure or statement list.
    let scope: SyntaxIdentifier?
    /// Declared at file scope: visible everywhere, after locals and the enclosing type's members (G2).
    let isGlobal: Bool
    /// The type of an unannotated binding: `T` for `= T(…)` and `@Environment(T.self)` (J1, J2).
    let inferredType: String?
    /// `k` for `@Environment(\.k)`: the binding has the type of `EnvironmentValues.k` (J2).
    let environmentKey: String?
    /// The qualified names of the types around the declaration, innermost first, for resolving its type (L4).
    let lexicalTypes: [String]
    /// The context file that declares it, as the request named it, and the line, for a finding to name it (#148).
    let file: String
    let line: Int
    /// `private` or `fileprivate`, itself or through a type or extension around it: only its own file can see it.
    let isFilePrivate: Bool
    /// For a local: where it can first be read (the end of the binding, parameter or pattern that declares it), and the
    /// `guard`'s failure block that can't read it, for a `guard` binding (#148 review 1).
    let visibleFrom: AbsolutePosition
    let hiddenIn: SyntaxIdentifier?
}

/// A parameter of a function or initializer, or a memberwise property.
struct Parameter {
    /// The argument label; nil for an unlabeled (`_`) parameter.
    let label: String?
    /// The declared type (`annotationName`); a `ShapeStyle`-constrained generic, `some ShapeStyle` or
    /// `AnyShapeStyle` is `ShapeStyle` (ruling F10).
    let type: String?
    /// The parameter's (or memberwise property's) own declaration; nil for an unnamed `_` parameter.
    let declaration: Int?
    /// For an initializer parameter, the type whose same-named property also counts (ruling F9).
    let owner: String?
    let name: String
}

struct FunctionSignature {
    let parameters: [Parameter]
    let returnsView: Bool
    /// The body's single expression or every `return`; nil when that can't be read (J5).
    let results: [ExprSyntax]?
    /// The qualified type, or the extended type, that declares it; nil for a global function (L2).
    let owner: String?
    let isStatic: Bool
}

/// How a name chain resolved: the declarations that decide it, and which scope supplied them.
struct Resolution {
    let name: String
    let isChain: Bool
    /// Empty for a runtime value: a name declared nowhere, or a chain rooted in a runtime value (H3).
    let candidates: [Declaration]
    /// Identifies the candidate set for memoisation: `local:<ids>`, `member:<type>`, `global`, `members`, `all`.
    let scopeKey: String
}

extension Declaration {
    /// Known only at run time (ruling R1).
    var isRuntime: Bool {
        if case .runtime = value { return true }
        return false
    }
}

/// Every declaration and signature in one file. Ids are local until `NameTable` offsets them.
struct FileDeclarations {
    fileprivate let declarations: [Declaration]
    fileprivate let byNode: [SyntaxIdentifier: Int]
    /// The name of each declaration, by local id.
    fileprivate let names: [String]
    fileprivate let parameters: [SyntaxIdentifier: Parameter]
    fileprivate let functions: [String: [FunctionSignature]]
    fileprivate let initializers: [String: [[Parameter]]]
    fileprivate let types: Set<String>
    fileprivate let enumCases: [String: Set<String>]
    fileprivate let superclasses: [String: (name: String, lexical: [String])]

    init(_ tree: SourceFileSyntax, path: String, converter: SourceLocationConverter) {
        let collector = DeclarationCollector(path: path, converter: converter)
        collector.walk(tree)
        declarations = collector.declarations
        names = collector.declarationNames
        byNode = collector.byNode
        parameters = collector.parametersByNode
        functions = collector.functions
        initializers = collector.initializers
        types = collector.types
        enumCases = collector.enumCases
        superclasses = collector.superclasses
    }
}

/// Every declaration across `contextFiles`, and the signatures calls resolve to.
struct NameTable {
    private var byName: [String: [Declaration]] = [:]
    private var byID: [Int: Declaration] = [:]
    /// Members by owner type, then name; every member by name; globals by name; locals by scope node, then name.
    private var membersByOwner: [String: [String: [Declaration]]] = [:]
    private var membersByName: [String: [Declaration]] = [:]
    private var globalsByName: [String: [Declaration]] = [:]
    private var localsByScope: [SyntaxIdentifier: [String: [Declaration]]] = [:]
    private var byNode: [SyntaxIdentifier: Int] = [:]
    private var parameters: [SyntaxIdentifier: Parameter] = [:]
    private var functions: [String: [FunctionSignature]] = [:]
    /// Explicit initializer parameter lists, plus a struct's memberwise properties, by type name.
    private var initializers: [String: [[Parameter]]] = [:]
    /// Context types by qualified name (`ViewA.Metrics`), and the qualified names of each simple name (L4).
    private var types: Set<String> = []
    private var typesBySimpleName: [String: [String]] = [:]
    private var enumCases: [String: Set<String>] = [:]
    /// Each class's first inherited type as written, with the types around the class (K2, L4).
    private var superclasses: [String: (name: String, lexical: [String])] = [:]

    init(_ files: [FileDeclarations]) {
        var offset = 0
        for file in files {
            for local in file.declarations {
                let declaration = local.offset(by: offset)
                let name = file.names[local.id]
                byName[name, default: []].append(declaration)
                byID[declaration.id] = declaration
                if let owner = declaration.owner {
                    membersByOwner[owner, default: [:]][name, default: []].append(declaration)
                    membersByName[name, default: []].append(declaration)
                } else if declaration.isGlobal {
                    globalsByName[name, default: []].append(declaration)
                } else if let scope = declaration.scope {
                    localsByScope[scope, default: [:]][name, default: []].append(declaration)
                }
            }
            for (node, id) in file.byNode { byNode[node] = id + offset }
            for (node, parameter) in file.parameters { parameters[node] = parameter.offset(by: offset) }
            for (name, signatures) in file.functions {
                functions[name, default: []] += signatures.map {
                    FunctionSignature(parameters: $0.parameters.map { $0.offset(by: offset) }, returnsView: $0.returnsView,
                                      results: $0.results, owner: $0.owner, isStatic: $0.isStatic)
                }
            }
            for (type, lists) in file.initializers {
                initializers[type, default: []] += lists.map { $0.map { $0.offset(by: offset) } }
            }
            types.formUnion(file.types)
            for type in file.types { typesBySimpleName[simpleName(type), default: []].append(type) }
            enumCases.merge(file.enumCases) { $0.union($1) }
            superclasses.merge(file.superclasses) { first, _ in first }
            offset += file.declarations.count
        }
    }

    func declarations(of name: String) -> [Declaration] {
        byName[name] ?? []
    }

    func declaration(id: Int) -> Declaration? {
        byID[id]
    }

    /// The id of the declaration a node (a binding or a parameter) makes.
    func declarationID(at node: some SyntaxProtocol) -> Int? {
        byNode[node.id]
    }

    /// What every function named `name` in `contextFiles` returns, or nil when none is declared there (J5).
    func functionResults(_ name: String) -> [[ExprSyntax]?]? {
        functions[name].map { $0.map(\.results) }
    }

    /// A function or initializer parameter's signature entry, by its node.
    func parameter(at node: FunctionParameterSyntax) -> Parameter? {
        parameters[node.id]
    }

    func members(of type: String, named name: String) -> [Declaration] {
        membersByOwner[type]?[name] ?? []
    }

    /// The declarations a name or member chain used in `file` can refer to, for a rule that judges the name by them
    /// (`Text(label)`, #148): scope-first, as `resolve` (locals and parameters in scope, the enclosing type's members,
    /// globals, the members of the type a chain's prefix names), leaving out every declaration that can't be the one
    /// meant: one `private` or `fileprivate` in another file, a local out of scope, and, for a bare name no scope
    /// answers, a member of a context struct, enum, actor or class that is neither around the use nor a superclass of
    /// one (a protocol's or an external type's extension may be inherited, so it stays). A chain whose prefix the
    /// checker can't type keeps every visible member of the name. Empty when the name is declared nowhere it can see.
    ///
    /// Review fixes: a local answers only where Swift lets it be read (after its declaration, never in the failure block
    /// of the `guard` that binds it); a bare name that no local or member of the type around it answers keeps, beside
    /// the globals, every member it may inherit or reach (`fallbackCanReach`); every step of a receiver's lookup sees
    /// only what `file` can; a projected value (`$title`) is not its wrapped value, so it has no referent here.
    /// `isCertain` is false when the declarations are only those the name may refer to (by-name), so a finding says
    /// "may refer to".
    func referents(of expr: ExprSyntax, in file: String) -> (declarations: [Declaration], isCertain: Bool) {
        if projectedRoot(expr) { return ([], true) }
        let site = UseSite(Syntax(expr))
        let position = expr.positionAfterSkippingLeadingTrivia
        let visible = { (declaration: Declaration) -> Bool in
            if declaration.isFilePrivate && declaration.file != file { return false }
            guard declaration.owner == nil, !declaration.isGlobal, declaration.scope != nil, declaration.file == file else { return true }
            if declaration.visibleFrom > position { return false }
            return declaration.hiddenIn.map { !site.ancestors.contains($0) } ?? true
        }
        let isChain: Bool
        let name: String
        if let reference = referencedName(expr, rawTypes: []), let resolved = resolve(expr, rawTypes: [], visible: visible) {
            switch resolved.scopeKey {
            case "none": return ([], true)
            case "runtime", "members": break
            case "all": return (resolved.candidates, false)
            default: return (resolved.candidates, true)
            }
            (name, isChain) = (reference.name, reference.isChain)
        } else if let member = unwrapped(expr).as(MemberAccessExprSyntax.self), member.declName.argumentNames == nil {
            // `rows[0].title`, `make().title`: a member of a value the checker can't type.
            (name, isChain) = (bareName(member.declName.baseName.text), true)
        } else {
            return ([], true)
        }
        return ((isChain ? membersByName[name] ?? [] : declarations(of: name)).filter(visible), false)
    }

    /// Whether a name chain starts with a projected value (`$title`, `$model.title`).
    private func projectedRoot(_ expr: ExprSyntax) -> Bool {
        var current = unwrapped(expr)
        while let member = current.as(MemberAccessExprSyntax.self), let base = member.base { current = unwrapped(base) }
        return current.as(DeclReferenceExprSyntax.self)?.baseName.text.hasPrefix("$") == true
    }

    /// True when every function named `name` in `contextFiles` returns a view (ruling F11).
    func returnsView(_ name: String) -> Bool {
        guard let signatures = functions[name], !signatures.isEmpty else { return false }
        return signatures.allSatisfy(\.returnsView)
    }

    /// The candidate parameter lists of a call: the initializers of a type declared in `contextFiles`
    /// (`Card(…)`, `Card.init(…)`, or `.init(…)` whose type is `type`), the functions the call resolves to (L2),
    /// or else every function with the callee's name.
    func parameterLists(for call: FunctionCallExprSyntax, type: String? = nil) -> [[Parameter]] {
        if let type = type ?? writtenInitializedType(call) ?? delegatedInitializerType(call) {
            let lexical = hasNestedType(named: type) ? lexicalTypeNames(Syntax(call)) : []
            return initializers[resolveType(type, lexical: lexical) ?? withoutModule(type)] ?? []
        }
        if let candidates = functionCandidates(for: call) { return candidates.signatures.map(\.parameters) }
        // A bare call no method or global answers can't reach another type's methods (M4).
        if call.calledExpression.is(DeclReferenceExprSyntax.self) { return [] }
        return call.calleeName.flatMap { functions[$0] }?.map(\.parameters) ?? []
    }

    /// Whether a call resolves to methods that types declared in `contextFiles` own (`palette.tint(expanded)`),
    /// so it is the user's method and not the SwiftUI modifier of that name (M5).
    func callsContextMethod(_ call: FunctionCallExprSyntax) -> Bool {
        guard let candidates = functionCandidates(for: call) else { return false }
        return candidates.signatures.allSatisfy { $0.owner.map(types.contains) ?? false }
    }

    /// The external type of a value a method is called on (M1): a name whose type is declared outside
    /// `contextFiles` (`label` for `let label = UILabel()`, `super` in a `UIView` subclass), or an inline
    /// initializer of such a type (`UIFontMetrics(forTextStyle: .body)`). Nil for a context type, a type name
    /// itself, or a value of unknown type.
    func externalType(of base: ExprSyntax) -> String? {
        let expr = unwrapped(base)
        if let call = expr.as(FunctionCallExprSyntax.self) {
            guard let written = writtenInitializedType(call) else { return nil }
            let lexical = hasNestedType(named: written) ? lexicalTypeNames(Syntax(call)) : []
            return resolveType(written, lexical: lexical) == nil ? withoutModule(written) : nil
        }
        guard var chain = nameChain(expr), !isTypeReference(expr) else { return nil }
        if chain.count > 1, frameworkModules.contains(chain[0]) { chain.removeFirst() }
        if case .type(let type, false) = walk(chain, UseSite(Syntax(expr))) { return type }
        return nil
    }

    /// The functions in `contextFiles` a call resolves to, owner first (L2, M4). A bare `f(…)` inside a type
    /// resolves as `self.f(…)` does: to the type's own methods or its context superclasses', then to methods
    /// declared in extensions of external types or protocols; then, as Swift's lookup does, to the methods of the
    /// types around it; then to global functions; then by name to any other function that isn't a context
    /// type's method, which Swift can't call bare. A call on a value or a type (`palette.radius()`, `self.f()`,
    /// `super.f()`, `Color.status(…)`, `UIFontMetrics(…).f()`) resolves to the methods that value's type
    /// declares, directly, in a context superclass or in an extension, else to those in extensions of external
    /// types or protocols. Nil when the call isn't to such a function: a constructor, an implicit member, or a
    /// method on a value of external or unknown type (L2(4)). The key names the candidate set, for memoisation.
    func functionCandidates(for call: FunctionCallExprSyntax) -> (signatures: [FunctionSignature], key: String)? {
        guard let name = call.calleeName, let all = functions[name] else { return nil }
        let callee = call.calledExpression.as(GenericSpecializationExprSyntax.self)?.expression ?? call.calledExpression
        if callee.is(DeclReferenceExprSyntax.self) {
            guard name.first?.isUppercase != true else { return nil }
            let site = UseSite(Syntax(call))
            if let type = site.enclosingType {
                let found = methods(of: type, named: name)
                if !found.isEmpty { return (found, "method:\(type).\(name)") }
            }
            for type in site.lexicalTypes.dropFirst() {
                let own = ownMethods(of: type, named: name)
                if !own.isEmpty { return (own, "method:\(type).\(name)") }
            }
            let globals = all.filter { $0.owner == nil }
            if !globals.isEmpty { return (globals, "global:\(name)") }
            let rest = all.filter { $0.owner.map { !types.contains($0) } ?? true }
            return rest.isEmpty ? nil : (rest, "all:\(name)")
        }
        guard let base = callee.as(MemberAccessExprSyntax.self)?.base, let type = valueType(base, UseSite(Syntax(call))) else { return nil }
        let found = methods(of: type, named: name)
        return found.isEmpty ? nil : (found, "method:\(type).\(name)")
    }

    /// Static functions named `name` declared on one of `owners` in `contextFiles` (`extension Font { static func
    /// cardTitle(…) }`), for an implicit-member call in a position of that type (L6).
    func staticFunctions(named name: String, owners: Set<String>) -> [FunctionSignature] {
        (functions[name] ?? []).filter { $0.isStatic && $0.owner.map(owners.contains) == true }
    }

    /// A type's methods named `name`, else its context superclasses', else those declared in extensions of
    /// external types or protocols (`extension View { func cardGap() … }`), which it may inherit.
    private func methods(of type: String, named name: String) -> [FunctionSignature] {
        let own = ownMethods(of: type, named: name)
        return own.isEmpty ? externalMethods(named: name, except: type) : own
    }

    /// Methods named `name` declared in extensions of types or protocols outside `contextFiles`, other than `type`.
    private func externalMethods(named name: String, except type: String?) -> [FunctionSignature] {
        (functions[name] ?? []).filter { $0.owner.map { $0 != type && !types.contains($0) } ?? false }
    }

    private func ownMethods(of type: String, named name: String) -> [FunctionSignature] {
        var current: String? = type
        var seen: Set<String> = []
        while let type = current, seen.insert(type).inserted {
            let found = (functions[name] ?? []).filter { $0.owner == type }
            if !found.isEmpty { return found }
            current = superclass(of: type)
        }
        return []
    }

    /// The type of the value or type a method is called on (`self`, `super`, `palette`, `Color`, `Theme.shared`,
    /// `Theme.Palette()`): a context type's qualified name or an external type's name. Nil for a runtime value of
    /// unknown type.
    private func valueType(_ base: ExprSyntax, _ site: UseSite) -> String? {
        if let call = unwrapped(base).as(FunctionCallExprSyntax.self) {
            guard let written = writtenInitializedType(call) else { return nil }
            return resolveType(written, at: site) ?? withoutModule(written)
        }
        guard var chain = nameChain(base) else { return nil }
        if chain.count > 1, frameworkModules.contains(chain[0]) { chain.removeFirst() }
        if case .type(let type, _) = walk(chain, site) { return type }
        return nil
    }

    /// A type name resolved where it is written (L4): as nested in the innermost enclosing type (or a context
    /// superclass of it), then along the enclosing types, then at top level, then by its simple name when only
    /// one type has it. Each further component of a dotted name is nested in the previous one. Nil for a type
    /// not declared in `contextFiles`.
    func resolveType(_ name: String, lexical: [String]) -> String? {
        let components = selfResolved(withoutModule(name), lexical).split(separator: ".").map(String.init)
        guard let first = components.first, first.first?.isUppercase == true else { return nil }
        var base: String
        if let nested = lexical.lazy.compactMap({ self.nested(first, in: $0) }).first {
            base = nested
        } else if types.contains(first) {
            base = first
        } else if let only = typesBySimpleName[first], only.count == 1 {
            base = only[0]
        } else {
            return nil
        }
        for component in components.dropFirst() {
            guard types.contains("\(base).\(component)") else { return nil }
            base = "\(base).\(component)"
        }
        return base
    }

    /// `resolveType` at a use site, reading the enclosing types only when a nested type could match.
    private func resolveType(_ name: String, at site: UseSite) -> String? {
        resolveType(name, lexical: hasNestedType(named: name) ? site.lexicalTypes : [])
    }

    /// Whether a type named like the first component of `name` is nested in another, or is `Self`, so resolving
    /// `name` depends on where it is written.
    private func hasNestedType(named name: String) -> Bool {
        let first = withoutModule(name).split(separator: ".").first.map(String.init) ?? name
        return first == "Self" || typesBySimpleName[first]?.contains { $0 != first } == true
    }

    /// `name` declared in `type` or, as Swift's lookup inherits them, in one of its context superclasses.
    private func nested(_ name: String, in type: String) -> String? {
        var current: String? = type
        var seen: Set<String> = []
        while let type = current, seen.insert(type).inserted {
            if types.contains("\(type).\(name)") { return "\(type).\(name)" }
            current = superclass(of: type)
        }
        return nil
    }

    private func superclass(of type: String) -> String? {
        guard let declared = superclasses[type] else { return nil }
        return resolveType(declared.name, lexical: declared.lexical)
    }

    /// `self.init(…)` / `Self.init(…)` inside a type's initializer: that type (H11).
    private func delegatedInitializerType(_ call: FunctionCallExprSyntax) -> String? {
        guard let member = call.calledExpression.as(MemberAccessExprSyntax.self), member.declName.baseName.text == "init",
              let base = member.base?.as(DeclReferenceExprSyntax.self), ["self", "Self"].contains(base.baseName.text) else { return nil }
        return UseSite(Syntax(call)).enclosingType
    }

    /// Scope-first resolution (rulings F12, G2, H3). A bare name resolves to the locals and parameters visible
    /// where it is used, then to the enclosing type's members, then to globals, else to every declaration of the
    /// name (the conservative by-name fallback). A chain (`self.x`, `Self.x`, `Type.x`, `a.b.x`) resolves within
    /// the type its prefix names; a chain rooted in a runtime value (a parameter, a stored property without a
    /// value, a name declared nowhere) is runtime; otherwise it can reach only type members, never a local,
    /// parameter or global. Chains rooted in a raw type (`Color.red`) or `DS` aren't names: nil.
    func resolve(_ expr: ExprSyntax, rawTypes: Set<String>) -> Resolution? {
        resolve(expr, rawTypes: rawTypes, visible: nil)
    }

    /// `resolve`, seeing only the declarations `visible` admits (`referents`, #148): a scope whose declarations it all
    /// leaves out doesn't answer, and the by-name fallback keeps only those that can be the one meant.
    private func resolve(_ expr: ExprSyntax, rawTypes: Set<String>, visible: ((Declaration) -> Bool)?) -> Resolution? {
        guard let reference = referencedName(expr, rawTypes: rawTypes), var chain = nameChain(expr) else { return nil }
        if chain.count > 1, frameworkModules.contains(chain[0]) { chain.removeFirst() }
        let name = reference.name
        func resolution(_ candidates: [Declaration], _ scopeKey: String) -> Resolution {
            Resolution(name: name, isChain: reference.isChain, candidates: candidates, scopeKey: scopeKey)
        }
        guard byName[name] != nil else { return resolution([], "none") }
        let site = UseSite(Syntax(expr))
        if chain.count == 1 {
            let (scoped, key) = bareCandidates(name, site, visible: visible)
            guard scoped.isEmpty else { return resolution(scoped, key) }
            guard let visible else { return resolution(declarations(of: name), "all") }
            return resolution(reachable(name, site, visible), "all")
        }
        switch prefixKind(Array(chain.dropLast()), site, visible: visible) {
        case .runtime:
            return resolution([], "runtime")
        case .type(let type):
            // A member the type doesn't declare comes from an extension of an external protocol or type in
            // `contextFiles`, else it is inherited from the SDK and runtime (J1).
            let members = memberCandidates(of: type, named: name, visible: visible)
            return members.isEmpty ? resolution([], "runtime") : resolution(members, "member:\(type)")
        case .unknown:
            return resolution((membersByName[name] ?? []).filter { visible?($0) ?? true }, "members")
        }
    }

    /// Locals and parameters visible at the use, then the enclosing type's members, then globals.
    /// With `visible` (the string rule, #148): only what it admits, at each scope and each inheritance level, and no
    /// global tier, since a global doesn't hide a member the type may inherit (review 2): the caller goes on to
    /// `reachable`.
    private func bareCandidates(_ name: String, _ site: UseSite, visible: ((Declaration) -> Bool)? = nil) -> (declarations: [Declaration], key: String) {
        let keep = { (found: [Declaration]) in visible.map { found.filter($0) } ?? found }
        // The nearest scope that declares the name shadows the ones around it.
        if let locals = site.ancestors.lazy.compactMap({ self.localsByScope[$0]?[name].map(keep) }).first(where: { !$0.isEmpty }) {
            return (locals, "local:" + locals.map { String($0.id) }.joined(separator: ","))
        }
        if let type = site.enclosingType {
            let members = inheritedMembers(of: type, named: name, visible: visible)
            if !members.isEmpty { return (members, "member:\(type)") }
        }
        if visible != nil { return ([], "global") }
        return (globalsByName[name] ?? [], "global")
    }

    /// For the string rule, a bare name no local or member of the type around it answers: every visible declaration
    /// that can be the one meant, globals and members it may inherit or reach together (#148, review 2).
    private func reachable(_ name: String, _ site: UseSite, _ visible: (Declaration) -> Bool) -> [Declaration] {
        declarations(of: name).filter { visible($0) && fallbackCanReach($0, site) }
    }

    /// For a bare name no scope answers (#148): whether a declaration can still be the one meant. A local or parameter
    /// can't (one in scope would have answered), nor a member of a context struct, enum, actor or class other than
    /// the types around the use and their context superclasses, which a bare name can't reach. A global, and a member
    /// of a protocol or of an external type's extension (which the enclosing type may inherit), can.
    private func fallbackCanReach(_ declaration: Declaration, _ site: UseSite) -> Bool {
        guard let owner = declaration.owner else { return declaration.isGlobal || declaration.scope == nil }
        guard types.contains(owner) else { return true }
        for type in site.lexicalTypes {
            var current: String? = resolveType(type, lexical: site.lexicalTypes) ?? type
            var seen: Set<String> = []
            while let candidate = current, seen.insert(candidate).inserted {
                if candidate == owner { return true }
                current = superclass(of: candidate)
            }
        }
        return false
    }

    /// A context type's own members named `name`, else those declared in extensions of types or protocols that
    /// aren't declared in `contextFiles` (`extension View { var cardGap … }`), which it may inherit.
    private func memberCandidates(of type: String, named name: String, visible: ((Declaration) -> Bool)? = nil) -> [Declaration] {
        let own = inheritedMembers(of: type, named: name, visible: visible)
        if !own.isEmpty { return own }
        return (membersByName[name] ?? []).filter { ($0.owner.map { !types.contains($0) } ?? false) && (visible?($0) ?? true) }
    }

    /// A type's members named `name`, else those of its superclasses declared in `contextFiles` (K2). With `visible`, a
    /// level whose members it all leaves out doesn't answer (#148 review 3).
    private func inheritedMembers(of type: String, named name: String, visible: ((Declaration) -> Bool)? = nil) -> [Declaration] {
        var current: String? = type
        var seen: Set<String> = []
        while let type = current, seen.insert(type).inserted {
            let found = members(of: type, named: name).filter { visible?($0) ?? true }
            if !found.isEmpty { return found }
            current = superclass(of: type)
        }
        return []
    }

    /// The type a set of declarations agrees on: an annotation, a type inferred from `T(…)` or
    /// `@Environment(T.self)`, the type of `T.member` for `= T.member` (L8), or the type of `EnvironmentValues.k`
    /// for `@Environment(\.k)` (K5). A context type is named by its qualified name, any other by its name.
    private func commonType(_ declarations: [Declaration], depth: Int = 0) -> String? {
        guard depth < 8 else { return nil }
        let typesOf: [String?] = declarations.map { declaration in
            if let written = declaration.annotation ?? declaration.inferredType {
                // `static let standard = Self()` / `: Self` names the enclosing type (M8).
                let named = selfResolved(withoutModule(written), declaration.lexicalTypes)
                return resolveType(named, lexical: declaration.lexicalTypes) ?? named
            }
            if let key = declaration.environmentKey {
                // The key's own type, annotated or inferred (`@Entry var themeA = ThemeA()`, K5).
                let entries = members(of: "EnvironmentValues", named: key).filter { $0.environmentKey == nil }
                return entries.isEmpty ? nil : commonType(entries, depth: depth + 1)
            }
            // `@Entry var motionTheme = MotionTheme.standard`: the type of the static member it reads (L8).
            if case .expressions(let values) = declaration.value, values.count == 1, let chain = nameChain(values[0]),
               chain.count >= 2, var current = resolveType(chain[0], lexical: declaration.lexicalTypes) {
                for component in chain.dropFirst() {
                    if types.contains("\(current).\(component)") { current = "\(current).\(component)"; continue }
                    let typed = members(of: current, named: component)
                    guard !typed.isEmpty, let next = commonType(typed, depth: depth + 1) else { return nil }
                    current = next
                }
                return current
            }
            return nil
        }
        guard !typesOf.isEmpty, typesOf.allSatisfy({ $0 != nil }), Set(typesOf.compactMap { $0 }).count == 1 else { return nil }
        return typesOf.first ?? nil
    }

    private enum ChainKind { case type(String, isContext: Bool), runtime, unknown }

    /// What a name chain denotes (J1, K1, L4): a type declared in `contextFiles` (or a value of one), an external
    /// type (or a value of one), a runtime value, or something the checker can't tell.
    /// - A root that is no local, member or global is runtime (`view` in a `UIViewController`), unless it is a
    ///   lone capitalised name (`Color`), which names an external type.
    /// - A member of an external type is runtime.
    /// - A member a context type doesn't declare, nor an external extension, is inherited from the SDK: runtime.
    private func walk(_ chain: [String], _ site: UseSite, visible: ((Declaration) -> Bool)? = nil) -> ChainKind {
        guard let first = chain.first else { return .unknown }
        var current: String
        if first == "self" || first == "Self" {
            guard let type = site.enclosingType else { return .unknown }
            current = type
        } else if first == "super" {
            // `super` is the enclosing class's superclass: a context one, or else an external type (M7).
            guard let type = site.enclosingType, let declared = superclasses[type] else { return .runtime }
            guard let superclass = superclass(of: type) else {
                return chain.count == 1 ? .type(withoutModule(declared.name), isContext: false) : .runtime
            }
            current = superclass
        } else if let type = resolveType(first, at: site) {
            current = type
        } else {
            var declarations = bareCandidates(first, site, visible: visible).declarations
            if declarations.isEmpty, let visible { declarations = reachable(first, site, visible) }
            guard !declarations.isEmpty else {
                return chain.count == 1 && first.first?.isUppercase == true ? .type(first, isContext: false) : .runtime
            }
            guard let type = commonType(declarations) else {
                return declarations.allSatisfy(\.isRuntime) ? .runtime : .unknown
            }
            guard types.contains(type) else { return chain.count == 1 ? .type(type, isContext: false) : .runtime }
            current = type
        }
        for component in chain.dropFirst() {
            // A nested type (`Constants.Motion`, `Self.Metrics`) names the next type to look in (K1, L4).
            if let nested = nestedType(component, in: current, site) { current = nested; continue }
            if enumCases[current]?.contains(component) == true { continue }
            let members = memberCandidates(of: current, named: component, visible: visible)
            guard !members.isEmpty else { return .runtime }
            guard let type = commonType(members) else {
                return members.allSatisfy(\.isRuntime) ? .runtime : .unknown
            }
            guard types.contains(type) else { return .runtime }
            current = type
        }
        return .type(current, isContext: true)
    }

    /// A chain component naming a type: nested in the current type first, then along the enclosing types at the
    /// use site, then at top level, then by a unique simple name (L4).
    private func nestedType(_ component: String, in current: String, _ site: UseSite) -> String? {
        guard component.first?.isUppercase == true else { return nil }
        return nested(component, in: current) ?? resolveType(component, at: site)
    }

    private enum PrefixKind { case type(String), runtime, unknown }

    /// What a chain prefix (`self`, `theme`, `self.theme`, `Tone.primary`, `proxy.size`) denotes for resolving
    /// its last member: a context type, a runtime value (an external type's members are), or unknown.
    private func prefixKind(_ prefix: [String], _ site: UseSite, visible: ((Declaration) -> Bool)? = nil) -> PrefixKind {
        switch walk(prefix, site, visible: visible) {
        case .type(let type, true): .type(type)
        case .type(_, false), .runtime: .runtime
        case .unknown: .unknown
        }
    }
}

/// Where a name is used: its ancestors (which locals it can see) and the type it sits in.
private final class UseSite {
    let ancestors: [SyntaxIdentifier]
    private let node: Syntax
    /// The qualified names of the enclosing types, innermost first (L4), computed when first needed.
    lazy var lexicalTypes: [String] = lexicalTypeNames(node)
    var enclosingType: String? { lexicalTypes.first }

    init(_ node: Syntax) {
        var ancestors: [SyntaxIdentifier] = []
        var child = node
        while let ancestor = child.parent {
            // An `if let` binding isn't visible in the `else` of its `if`.
            let isElse = ancestor.as(IfExprSyntax.self)?.elseBody.map { Syntax($0).id == child.id } ?? false
            if !isElse { ancestors.append(ancestor.id) }
            child = ancestor
        }
        self.ancestors = ancestors
        self.node = node
    }
}

/// The qualified names of the types around a node, innermost first: `["Panel.Metrics", "Panel"]` (L4).
private func lexicalTypeNames(_ node: Syntax) -> [String] {
    // One walk up, collecting each type's own name (an extension's is its whole extended type), innermost first.
    var parts: [(name: String, isExtension: Bool)] = []
    var current = node.parent
    while let ancestor = current {
        switch ancestor.kind {
        case .extensionDecl:
            parts.append((withoutModule(compactText(ancestor.cast(ExtensionDeclSyntax.self).extendedType)), true))
        case .structDecl, .classDecl, .enumDecl, .actorDecl, .protocolDecl:
            if let name = typeName(ancestor) { parts.append((name, false)) }
        default:
            break
        }
        current = ancestor.parent
    }
    var names: [String] = []
    var outer: String?
    for part in parts.reversed() {
        let name = part.isExtension ? part.name : outer.map { "\($0).\(part.name)" } ?? part.name
        names.append(name)
        outer = name
    }
    return names.reversed()
}

/// The qualified name of a type declaration: its name after the qualified name of the type around it
/// (`Panel.Metrics`).
private func qualifiedTypeName(_ node: Syntax) -> String? {
    guard let own = typeName(node) else { return nil }
    return lexicalTypeNames(node).first.map { "\($0).\(own)" } ?? own
}

/// The name of a type declaration.
private func typeName(_ node: Syntax) -> String? {
    switch node.as(SyntaxEnum.self) {
    case .structDecl(let decl): bareName(decl.name.text)
    case .classDecl(let decl): bareName(decl.name.text)
    case .enumDecl(let decl): bareName(decl.name.text)
    case .actorDecl(let decl): bareName(decl.name.text)
    case .protocolDecl(let decl): bareName(decl.name.text)
    default: nil
    }
}

/// `Stop` for `Gradient.Stop`.
func simpleName(_ type: String) -> String {
    type.split(separator: ".").last.map(String.init) ?? type
}

/// The element type of `[T]` or `Array<T>` (without `?`), or nil for anything else.
func arrayElement(_ type: String) -> String? {
    var inner: Substring
    if type.hasPrefix("["), type.hasSuffix("]"), !type.contains(":") {
        inner = type.dropFirst().dropLast()
    } else if type.hasPrefix("Array<"), type.hasSuffix(">") {
        inner = type.dropFirst("Array<".count).dropLast()
    } else {
        return nil
    }
    while inner.hasSuffix("?") || inner.hasSuffix("!") { inner = inner.dropLast() }
    return withoutModule(String(inner))
}

private extension Declaration {
    func offset(by offset: Int) -> Declaration {
        Declaration(id: id + offset, value: value, annotation: annotation, isView: isView, isVariable: isVariable,
                    owner: owner, scope: scope, isGlobal: isGlobal, inferredType: inferredType, environmentKey: environmentKey,
                    lexicalTypes: lexicalTypes, file: file, line: line, isFilePrivate: isFilePrivate,
                    visibleFrom: visibleFrom, hiddenIn: hiddenIn)
    }
}

private extension Parameter {
    func offset(by offset: Int) -> Parameter {
        Parameter(label: label, type: type, declaration: declaration.map { $0 + offset }, owner: owner, name: name)
    }
}

private final class DeclarationCollector: SyntaxVisitor {
    var declarations: [Declaration] = []
    var declarationNames: [String] = []
    var byNode: [SyntaxIdentifier: Int] = [:]
    var parametersByNode: [SyntaxIdentifier: Parameter] = [:]
    var functions: [String: [FunctionSignature]] = [:]
    var initializers: [String: [[Parameter]]] = [:]
    var types: Set<String> = []
    var enumCases: [String: Set<String>] = [:]
    var superclasses: [String: (name: String, lexical: [String])] = [:]
    private let path: String
    private let converter: SourceLocationConverter

    init(path: String, converter: SourceLocationConverter) {
        self.path = path
        self.converter = converter
        super.init(viewMode: .sourceAccurate)
    }

    @discardableResult
    private func add(_ name: String, at node: some SyntaxProtocol, _ value: DeclaredValue, _ type: TypeSyntax?,
                     isView: Bool = false, isVariable: Bool = false, inferredType: String? = nil,
                     environmentKey: String? = nil) -> Int? {
        let name = bareName(name)
        guard name != "_" else { return nil }
        let place = placement(Syntax(node))
        let id = declarations.count
        declarations.append(Declaration(id: id, value: value, annotation: type.map(annotationName), isView: isView,
                                        isVariable: isVariable, owner: place.owner, scope: place.scope, isGlobal: place.isGlobal,
                                        inferredType: inferredType, environmentKey: environmentKey,
                                        lexicalTypes: lexicalTypeNames(Syntax(node)), file: path,
                                        line: converter.location(for: node.positionAfterSkippingLeadingTrivia).line,
                                        isFilePrivate: isFilePrivate(Syntax(node)),
                                        visibleFrom: node.endPositionBeforeTrailingTrivia, hiddenIn: guardFailureBlock(Syntax(node))))
        declarationNames.append(name)
        byNode[node.id] = id
        return id
    }

    override func visit(_ node: StructDeclSyntax) -> SyntaxVisitorContinueKind {
        if let name = qualifiedTypeName(Syntax(node)) { types.insert(name) }
        return .visitChildren
    }

    override func visit(_ node: ClassDeclSyntax) -> SyntaxVisitorContinueKind {
        if let name = qualifiedTypeName(Syntax(node)) {
            types.insert(name)
            if let inherited = node.inheritanceClause?.inheritedTypes.first?.type {
                superclasses[name] = (annotationName(inherited), lexicalTypeNames(Syntax(node)))
            }
        }
        return .visitChildren
    }

    override func visit(_ node: ActorDeclSyntax) -> SyntaxVisitorContinueKind {
        if let name = qualifiedTypeName(Syntax(node)) { types.insert(name) }
        return .visitChildren
    }

    override func visit(_ node: EnumDeclSyntax) -> SyntaxVisitorContinueKind {
        if let name = qualifiedTypeName(Syntax(node)) { types.insert(name) }
        return .visitChildren
    }

    override func visit(_ node: EnumCaseElementSyntax) -> SyntaxVisitorContinueKind {
        if let type = enclosingTypeName(Syntax(node)) { enumCases[type, default: []].insert(bareName(node.name.text)) }
        return .visitChildren
    }

    override func visit(_ node: PatternBindingSyntax) -> SyntaxVisitorContinueKind {
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self) {
            let variable = node.parent?.parent?.as(VariableDeclSyntax.self)
            let attributes = variable.map { compactText($0.attributes) } ?? ""
            let isView = node.typeAnnotation.map { isViewType($0.type) } == true || attributes.contains("@ViewBuilder")
            let environment = variable.flatMap { environmentAttribute($0.attributes) }
            add(pattern.identifier.text, at: node, bindingValues(node).map(DeclaredValue.expressions) ?? .runtime,
                node.typeAnnotation?.type, isView: isView, isVariable: true,
                inferredType: environment?.type ?? node.initializer.flatMap { initializedTypeName($0.value) },
                environmentKey: environment?.key)
        }
        return .visitChildren
    }

    override func visit(_ node: OptionalBindingConditionSyntax) -> SyntaxVisitorContinueKind {
        // `if let x`, `if let x = x` and `guard let x = x` rebind the outer `x`, so they add nothing new (G7).
        if let pattern = node.pattern.as(IdentifierPatternSyntax.self), let value = node.initializer?.value,
           value.as(DeclReferenceExprSyntax.self).map({ bareName($0.baseName.text) }) != bareName(pattern.identifier.text) {
            add(pattern.identifier.text, at: node, .expressions([value]), node.typeAnnotation?.type)
        }
        return .visitChildren
    }

    /// Names bound anywhere else: tuple patterns, `for` loops, `case let`, `catch let`.
    override func visit(_ node: IdentifierPatternSyntax) -> SyntaxVisitorContinueKind {
        if node.parent?.is(PatternBindingSyntax.self) != true, node.parent?.is(OptionalBindingConditionSyntax.self) != true {
            add(node.identifier.text, at: node, .runtime, nil)
        }
        return .visitChildren
    }

    override func visit(_ node: ClosureParameterSyntax) -> SyntaxVisitorContinueKind {
        add((node.secondName ?? node.firstName).text, at: node, .runtime, node.type)
        return .visitChildren
    }

    override func visit(_ node: ClosureShorthandParameterSyntax) -> SyntaxVisitorContinueKind {
        add(node.name.text, at: node, .runtime, nil)
        return .visitChildren
    }

    override func visit(_ node: FunctionDeclSyntax) -> SyntaxVisitorContinueKind {
        let generics = shapeStyleGenerics(node.genericParameterClause, node.genericWhereClause)
            .union(enclosingShapeStyleGenerics(Syntax(node)))
        let returnsView = node.signature.returnClause.map { isViewType($0.type) } == true
            || compactText(node.attributes).contains("@ViewBuilder")
        let isStatic = node.modifiers.contains { ["static", "class"].contains($0.name.text) }
        functions[bareName(node.name.text), default: []].append(
            FunctionSignature(parameters: parameters(node.signature.parameterClause, generics, owner: nil), returnsView: returnsView,
                              results: node.body.flatMap { getterValues($0.statements) },
                              owner: functionOwner(Syntax(node)), isStatic: isStatic))
        return .visitChildren
    }

    override func visit(_ node: InitializerDeclSyntax) -> SyntaxVisitorContinueKind {
        let generics = shapeStyleGenerics(node.genericParameterClause, node.genericWhereClause)
            .union(enclosingShapeStyleGenerics(Syntax(node)))
        let type = enclosingTypeName(Syntax(node))
        let list = parameters(node.signature.parameterClause, generics, owner: type)
        if let type { initializers[type, default: []].append(list) }
        return .visitChildren
    }

    override func visit(_ node: SubscriptDeclSyntax) -> SyntaxVisitorContinueKind {
        _ = parameters(node.parameterClause, [], owner: nil)
        return .visitChildren
    }

    override func visit(_ node: MacroDeclSyntax) -> SyntaxVisitorContinueKind {
        _ = parameters(node.signature.parameterClause, [], owner: nil)
        return .visitChildren
    }

    /// A struct's memberwise initializer takes its stored properties, except `let`s that have a value.
    /// Runs after the members are collected, so their declarations exist.
    override func visitPost(_ node: StructDeclSyntax) {
        let generics = shapeStyleGenerics(node.genericParameterClause, node.genericWhereClause)
        var memberwise: [Parameter] = []
        for member in node.memberBlock.members {
            guard let variable = member.decl.as(VariableDeclSyntax.self),
                  !variable.modifiers.contains(where: { ["static", "class"].contains($0.name.text) }) else { continue }
            let isLet = variable.bindingSpecifier.tokenKind == .keyword(.let)
            for binding in variable.bindings {
                guard let pattern = binding.pattern.as(IdentifierPatternSyntax.self), isStored(binding),
                      !(isLet && binding.initializer != nil), let id = byNode[binding.id] else { continue }
                let name = bareName(pattern.identifier.text)
                memberwise.append(Parameter(label: name, type: binding.typeAnnotation.map { parameterType($0.type, generics) },
                                            declaration: id, owner: nil, name: name))
            }
        }
        if let name = qualifiedTypeName(Syntax(node)) { initializers[name, default: []].append(memberwise) }
    }

    /// Declares each parameter and returns the signature's view of them.
    private func parameters(_ clause: FunctionParameterClauseSyntax, _ generics: Set<String>, owner: String?) -> [Parameter] {
        clause.parameters.map { parameter in
            let name = bareName((parameter.secondName ?? parameter.firstName).text)
            let label = bareName(parameter.firstName.text)
            let entry = Parameter(label: label == "_" ? nil : label, type: parameterType(parameter.type, generics),
                                  declaration: add(name, at: parameter, .runtime, parameter.type), owner: owner, name: name)
            parametersByNode[parameter.id] = entry
            return entry
        }
    }
}

/// Where a declaration is visible: as a member of a type, within a scope node, or (at file scope) globally.
private func placement(_ node: Syntax) -> (owner: String?, scope: SyntaxIdentifier?, isGlobal: Bool) {
    var current = node.parent
    while let ancestor = current {
        switch ancestor.as(SyntaxEnum.self) {
        case .memberBlockItemList:
            // Also inside a type's `#if`: the owner is the type around it.
            return (enclosingTypeName(ancestor), nil, false)
        case .codeBlockItemList where isFileLevel(ancestor):
            return (nil, nil, true)
        case .codeBlockItemList, .functionDecl, .initializerDecl, .subscriptDecl, .closureExpr, .forStmt,
             .switchCase, .catchClause, .ifExpr, .whileStmt, .macroDecl:
            // A `guard let` isn't listed: it binds into the statements after the guard, the enclosing list.
            return (nil, ancestor.id, false)
        default:
            break
        }
        current = ancestor.parent
    }
    return (nil, nil, false)
}

/// The failure block of the `guard` whose conditions declare `node`, which can't read what they bind (#148 review 1).
private func guardFailureBlock(_ node: Syntax) -> SyntaxIdentifier? {
    var child = node
    while let ancestor = child.parent {
        if let guardStmt = ancestor.as(GuardStmtSyntax.self) {
            return Syntax(guardStmt.conditions).id == child.id ? guardStmt.body.id : nil
        }
        if ancestor.is(CodeBlockSyntax.self) || ancestor.is(ClosureExprSyntax.self) || ancestor.is(MemberBlockSyntax.self) { return nil }
        child = ancestor
    }
    return nil
}

/// Whether a declaration, or a declaration or extension around it, is `private` or `fileprivate` (`private(set)` limits
/// only the setter), so that no other file can refer to it (#148).
private func isFilePrivate(_ node: Syntax) -> Bool {
    var current: Syntax? = node
    while let ancestor = current {
        if let modifiers = ancestor.asProtocol((any WithModifiersSyntax).self)?.modifiers,
           modifiers.contains(where: { ["private", "fileprivate"].contains($0.name.text) && $0.detail == nil }) {
            return true
        }
        current = ancestor.parent
    }
    return false
}

/// `@Environment(T.self)` gives the type `T`; `@Environment(\.k)` the key `k` (J2).
func environmentAttribute(_ attributes: AttributeListSyntax) -> (type: String?, key: String?)? {
    for element in attributes {
        guard case .attribute(let attribute) = element, withoutModule(compactText(attribute.attributeName)) == "Environment",
              case .argumentList(let arguments)? = attribute.arguments, let first = arguments.first?.expression else { continue }
        if first.is(KeyPathExprSyntax.self) { return (nil, compactText(first).split(separator: ".").last.map(String.init)) }
        if let member = first.as(MemberAccessExprSyntax.self), member.declName.baseName.tokenKind == .keyword(.self),
           let base = member.base {
            return (withoutModule(compactText(base)), nil)
        }
    }
    return nil
}

/// `T` for an initializer value `T(…)` / `T.init(…)`, and `A.B` for `A.B(…)` (J1, M3).
private func initializedTypeName(_ value: ExprSyntax) -> String? {
    unwrapped(value).as(FunctionCallExprSyntax.self).flatMap(writtenInitializedType)
}

/// The type a call initializes as written (`Theme.Card` for `Theme.Card(…)` and `Theme.Card.init(…)`), or nil
/// for a call that isn't an initializer.
func writtenInitializedType(_ call: FunctionCallExprSyntax) -> String? {
    guard initializedType(call) != nil else { return nil }
    let callee = call.calledExpression.as(GenericSpecializationExprSyntax.self)?.expression ?? call.calledExpression
    var text = withoutModule(compactText(callee))
    if text.hasSuffix(".init") { text.removeLast(".init".count) }
    return text
}

/// A type name with a leading `Self` replaced by the innermost enclosing type (M8).
private func selfResolved(_ name: String, _ lexical: [String]) -> String {
    guard name == "Self" || name.hasPrefix("Self."), let enclosing = lexical.first else { return name }
    return enclosing + name.dropFirst("Self".count)
}

/// A statement list at file scope: the file's own, or a file-level `#if` clause's (H5).
private func isFileLevel(_ list: Syntax) -> Bool {
    guard let parent = list.parent else { return false }
    if parent.is(SourceFileSyntax.self) { return true }
    guard parent.is(IfConfigClauseSyntax.self),
          let outer = parent.parent?.parent?.parent?.parent, outer.is(CodeBlockItemListSyntax.self) else { return false }
    return isFileLevel(outer)
}

/// The qualified name of the type or extension a declaration sits in (L4).
private func enclosingTypeName(_ node: Syntax) -> String? {
    lexicalTypeNames(node).first
}

/// The type a function is a member of: the type or extension whose member list declares it. A function nested
/// in another function or in a closure is local, not a method (L2).
private func functionOwner(_ node: Syntax) -> String? {
    guard node.parent?.is(MemberBlockItemSyntax.self) == true else { return nil }
    return enclosingTypeName(node)
}

/// Generic parameters constrained to `ShapeStyle` (`<S: ShapeStyle>`, `where S: ShapeStyle`).
private func shapeStyleGenerics(_ clause: GenericParameterClauseSyntax?, _ whereClause: GenericWhereClauseSyntax?) -> Set<String> {
    var names: Set<String> = []
    for parameter in clause?.parameters ?? [] where parameter.inheritedType.map({ withoutModule(compactText($0)) }) == "ShapeStyle" {
        names.insert(parameter.name.text)
    }
    for requirement in whereClause?.requirements ?? [] {
        if case .conformanceRequirement(let conformance) = requirement.requirement,
           withoutModule(compactText(conformance.rightType)) == "ShapeStyle" {
            names.insert(compactText(conformance.leftType))
        }
    }
    return names
}

private func enclosingShapeStyleGenerics(_ node: Syntax) -> Set<String> {
    var current = node.parent
    while let ancestor = current {
        if let decl = ancestor.as(StructDeclSyntax.self) { return shapeStyleGenerics(decl.genericParameterClause, decl.genericWhereClause) }
        if let decl = ancestor.as(ClassDeclSyntax.self) { return shapeStyleGenerics(decl.genericParameterClause, decl.genericWhereClause) }
        current = ancestor.parent
    }
    return []
}

/// A parameter's type, with `ShapeStyle` standing for `some ShapeStyle`, `AnyShapeStyle` and constrained generics.
private func parameterType(_ type: TypeSyntax, _ generics: Set<String>) -> String {
    var base = type
    while let optional = base.as(OptionalTypeSyntax.self) { base = optional.wrappedType }
    if let opaque = base.as(SomeOrAnyTypeSyntax.self), withoutModule(compactText(opaque.constraint)) == "ShapeStyle" { return "ShapeStyle" }
    var name = annotationName(type)
    // A `Binding<T>` parameter takes `.constant(x)` as `x` for a `T` (H11).
    if name.hasPrefix("Binding<"), name.hasSuffix(">") { name = withoutModule(String(name.dropFirst("Binding<".count).dropLast())) }
    if name == "AnyShapeStyle" || generics.contains(name) { return "ShapeStyle" }
    if let element = arrayElement(name), element == "AnyShapeStyle" || generics.contains(element) { return "[ShapeStyle]" }
    return name
}

/// A binding without a getter: plain storage, possibly with `willSet`/`didSet` observers.
private func isStored(_ binding: PatternBindingSyntax) -> Bool {
    switch binding.accessorBlock?.accessors {
    case nil: return true
    case .getter?: return false
    case .accessors(let accessors)?:
        let observers: [TokenKind] = [.keyword(.willSet), .keyword(.didSet)]
        return accessors.allSatisfy { observers.contains($0.accessorSpecifier.tokenKind) }
    }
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
