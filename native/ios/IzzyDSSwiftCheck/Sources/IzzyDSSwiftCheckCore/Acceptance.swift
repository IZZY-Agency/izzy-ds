import SwiftSyntax

/// `accepted(expr)`, which decides both the use rule and the declaration rule (spec §5.2). One instance
/// serves a whole run, so name resolutions are memoised across files.
final class Acceptance {
    let registry: Set<String>
    let rules: Rules
    /// Declarations across `contextFiles`, so indirection through another file is resolved.
    let names: NameTable
    /// Resolutions that started from an empty path: a pure function of the name, its form and the context.
    private var cache: [ResolutionKey: Bool] = [:]
    /// How many resolutions were computed rather than read from the cache (tests check memoisation).
    private(set) var resolutionCount = 0
    /// `isRuntimeValue` per declaration id and per function candidate set (J4).
    private var runtimeDeclarations: [Int: Bool] = [:]
    /// The declarations `isRuntimeValue` is reading now. A set of the whole run rather than an argument, so a
    /// cycle is seen however it comes back: through arithmetic, a call's arguments or `accepts`.
    private var runtimeInProgress: Set<Int> = []
    /// The same for `isRawChainArgument`, which comes back through the chains it finds in a value.
    private var rawArgumentsInProgress: Set<Int> = []
    private var runtimeFunctions: [String: Bool] = [:]
    /// `functionsAccepted` per candidate key and context (L1, M9).
    private var functionVerdicts: [String: Bool] = [:]
    /// The functions being judged by `functionsAccepted`, by candidate key and context, with their depth.
    private var functionsInProgress: [String: Int] = [:]
    /// The shallowest in-progress function re-entered since the innermost judgement began (`Int.max`: none). A
    /// verdict that depends on a function still in progress outside it isn't final, so it isn't memoised (M9).
    private var shallowestReentry = Int.max
    /// The values whose root a chained call may take R6's verdict from: accepted as a colour value, not as a
    /// view or shape (M6).
    private lazy var colorRootContext = ValueContext(key: "color-root", literals: rules.colorContext.literals,
                                                     skipsShapeRoots: false, acceptsInsets: false, acceptsZero: false,
                                                     implicitOwners: rules.colorContext.implicitOwners,
                                                     acceptsColorChains: true)

    init(registry: Set<String>, rules: Rules, names: NameTable) {
        self.registry = registry
        self.rules = rules
        self.names = names
    }

    func accepts(_ expr: ExprSyntax, _ context: ValueContext) -> Bool {
        accepts(expr, context, path: ResolutionPath())
    }

    private func accepts(_ expr: ExprSyntax, _ context: ValueContext, path: ResolutionPath) -> Bool {
        let expr = unwrapped(expr)
        // Zero, in any form, isn't a design value in a numeric position (rulings R3, G10).
        if context.acceptsZero, isZero(expr) { return true }
        // The negation of an accepted value (`-DS.Space.inlineMd`, H2).
        if let prefix = expr.as(PrefixOperatorExprSyntax.self), prefix.operator.text == "-" {
            return accepts(prefix.expression, context, path: path)
        }
        // A subscript's result is a runtime value (`self[FadeKey.self]`); what it reads is judged where declared.
        // An array literal's subscript is judged by its elements (`[13, 8][0]`, J5).
        if let subscriptCall = expr.as(SubscriptCallExprSyntax.self) {
            if let array = unwrapped(subscriptCall.calledExpression).as(ArrayExprSyntax.self) {
                return accepts(ExprSyntax(array), context, path: path)
            }
            return true
        }
        // 1. a registry symbol; 2. an allowed literal for the category; `nil`, the absence of a value (G8).
        let text = withoutModule(compactText(expr))
        if text == "nil" || registry.contains(text) || context.literals.contains(text) { return true }
        // 3. a name (`x`, `self.x`, `Self.x`, `Type.x`, `a.b.x`), judged by the declarations it resolves to.
        if let resolution = names.resolve(expr, rawTypes: rules.rawTypes) {
            return resolves(resolution, context, path: path)
        }
        // 4. an operator sequence: an unfolded ternary, whose `else` may be a whole expression (`c ? a : w / 2`);
        //    `a ?? b` with both sides accepted (G8); arithmetic with a runtime operand (H2).
        if let sequence = expr.as(SequenceExprSyntax.self) {
            return acceptsOperation(Array(sequence.elements), context, path: path)
        }
        // A ternary, `if` or `switch` expression whose every branch is accepted.
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map { accepts($0, context, path: path) } ?? false }
        }
        // A bridge of an accepted value: `UIColor(Color.ds.x)`, `Color(uiColor: …)`, `Font(uiFont)` (G9).
        if let call = expr.as(FunctionCallExprSyntax.self), bridgedArgument(call) != nil {
            return isAcceptedBridge(call)
        }
        // An array literal of accepted values (`colors: [Color.ds.a, Color.ds.b]`).
        if let array = expr.as(ArrayExprSyntax.self) {
            return array.elements.allSatisfy { accepts($0.expression, context, path: path) }
        }
        // A branch or name holding `CGSize(…)` / `CGPoint(…)` in a position that judges its components.
        if !context.components.isEmpty, let call = expr.as(FunctionCallExprSyntax.self), isGeometryConstructor(call) {
            return call.arguments.allSatisfy {
                context.components.contains($0.label?.text ?? "") && accepts($0.expression, context, path: path)
            }
        }
        // Length positions: `EdgeInsets(…)` / `.init(…)` built from accepted values.
        if context.acceptsInsets, let call = expr.as(FunctionCallExprSyntax.self), isInsetsConstructor(call) {
            return call.arguments.allSatisfy { accepts($0.expression, context, path: path) }
        }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            if let functions = contextFunctions(call, owners: context.implicitOwners) {
                // A function declared in `contextFiles`, in any position, whose every result is accepted there (K4
                // addendum, L2, L6): `.font(titleFont(for: sizeClass))`, `palette.gap(for: c)`, `.cardTitle(…)`.
                if functionsAccepted(functions, context) { return true }
            } else if context.numeric, acceptsNumericCall(call, context, path: path) {
                // In a numeric position, a conversion, `min`/`max`, or a method on a runtime value (K4, L3).
                return true
            }
        }
        // A member read on a call's result (`proxy.frame(in: .global).minY`) that is a runtime value (L7).
        if let member = expr.as(MemberAccessExprSyntax.self), member.base != nil, nameChain(expr) == nil, isRuntimeValue(expr) {
            return true
        }
        // A registry colour followed by argument-less reads and by calls without a raw argument:
        // `Color.ds.x.ignoresSafeArea(edges: .bottom)`, `.opacity(0)`, `.gradient` (rulings R4, R6, R6b).
        if context.acceptsColorChains, registryChain(expr, path: path) == .clean { return true }
        if context.skipsShapeRoots {
            let chain = callChainRoot(expr)
            if let root = chain.root.as(FunctionCallExprSyntax.self) {
                // 5. shapes and views built by a chain of calls, and gradients: their inner values are
                //    checked by their own rules.
                if let type = constructedType(root), type.first?.isUppercase == true, !rules.rawTypes.contains(type) { return true }
                if let name = root.calleeName, rules.checksOwnColors(name) { return true }
            }
            // A chain rooted in a call to a function that returns a view, with or without `self.`
            // (`makeBackground()`, `badge().clipShape(Circle())`; rulings F11, G5)…
            if let call = chain.root.as(FunctionCallExprSyntax.self) ?? chain.calls.last, let name = call.calleeName,
               names.returnsView(name) {
                return true
            }
            // …or in a View-typed name followed by modifiers (`badgeView.clipShape(Circle())`, G5).
            if !chain.calls.isEmpty, let resolution = names.resolve(chain.root, rawTypes: rules.rawTypes),
               !resolution.candidates.isEmpty, resolution.candidates.allSatisfy(\.isView) {
                return true
            }
        }
        return false
    }

    /// An operator sequence is judged by Swift's precedence (J6): a ternary's branches; then each side of `??`
    /// (G8); then arithmetic (H2, J12). Multiplicative arithmetic (`*`, `/`) with a runtime operand is runtime
    /// (`bounds.height / 2`). Additive arithmetic (`+`, `-`) with a non-zero literal term is raw even beside a
    /// runtime value (`insets.bottom + 24`), and otherwise runtime when a term is. Token-and-literal or
    /// literal-only arithmetic (`DS.Space.inlineMd * 2`) makes a value outside the token set.
    func acceptsOperation(_ elements: [ExprSyntax], _ context: ValueContext) -> Bool {
        acceptsOperation(elements, context, path: ResolutionPath())
    }

    private func acceptsOperation(_ elements: [ExprSyntax], _ context: ValueContext, path: ResolutionPath) -> Bool {
        if elements.count == 1 { return accepts(elements[0], context, path: path) }
        if let index = elements.firstIndex(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) {
            let then = elements[index].cast(UnresolvedTernaryExprSyntax.self).thenExpression
            return accepts(then, context, path: path) && acceptsOperation(Array(elements[(index + 1)...]), context, path: path)
        }
        if let sides = split(elements, at: ["??"]) {
            return sides.allSatisfy { acceptsOperation($0, context, path: path) }
        }
        return arithmeticIsRuntime(elements) ?? false
    }

    /// Whether arithmetic (`+ - * / %` only) is a runtime value under J12's rules, or nil for anything else.
    func arithmeticIsRuntime(_ elements: [ExprSyntax]) -> Bool? {
        guard operands(elements, joinedBy: arithmeticOperators) != nil else { return nil }
        let terms = split(elements, at: ["+", "-"]) ?? [elements]
        let factors = terms.map { term in stride(from: 0, to: term.count, by: 2).map { term[$0] } }
        if terms.count > 1, factors.contains(where: { term in
            term.allSatisfy { isNumberLiteral($0) } && !(term.count == 1 && isZero(term[0]))
        }) {
            return false
        }
        return factors.contains { term in term.contains { isRuntimeValue($0) } }
    }

    /// A value only known at run time (H2, J5): a name resolving only to runtime declarations or declared
    /// nowhere, a chain rooted in one, a subscript, a method on a runtime value or a static function on an
    /// external type with no raw argument (L3), a member read on such a call (L7), a free function declared
    /// nowhere whose arguments are accepted (`max(width, DS.x)`), a function in `contextFiles` whose results are
    /// runtime, or arithmetic that is runtime under J12. Memoised per declaration and function (J4).
    func isRuntimeValue(_ value: ExprSyntax) -> Bool {
        let expr = unwrapped(value)
        if isNumberLiteral(expr) { return false }
        if let prefix = expr.as(PrefixOperatorExprSyntax.self) { return isRuntimeValue(prefix.expression) }
        if let subscriptCall = expr.as(SubscriptCallExprSyntax.self) {
            if let array = unwrapped(subscriptCall.calledExpression).as(ArrayExprSyntax.self) {
                return !array.elements.isEmpty && array.elements.allSatisfy { isRuntimeValue($0.expression) }
            }
            return true
        }
        if let sequence = expr.as(SequenceExprSyntax.self) {
            return arithmeticIsRuntime(Array(sequence.elements)) ?? false
        }
        if let resolution = names.resolve(expr, rawTypes: rules.rawTypes) {
            return resolution.candidates.allSatisfy { declaration in
                if let known = runtimeDeclarations[declaration.id] { return known }
                // A cycle isn't runtime.
                guard runtimeInProgress.insert(declaration.id).inserted else { return false }
                defer { runtimeInProgress.remove(declaration.id) }
                let result: Bool
                switch declaration.value {
                case .runtime: result = true
                case .expressions(let values):
                    result = values.allSatisfy { isRuntimeValue($0) }
                }
                runtimeDeclarations[declaration.id] = result
                return result
            }
        }
        // A member read on a call's result is runtime when the call is (`proxy.frame(in: .local).height`, L7).
        if let member = expr.as(MemberAccessExprSyntax.self), let base = member.base, nameChain(expr) == nil {
            return isRuntimeValue(base)
        }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            if let functions = names.functionCandidates(for: call) { return functionIsRuntime(functions) }
            if let type = constructedType(call) {
                if numericConstructorTypes.contains(type) {
                    guard call.arguments.count == 1, let only = call.arguments.first else { return false }
                    // A conversion's argument is judged by H2: any runtime operand makes it runtime, so
                    // `CGFloat(depth + 1)` is runtime although `depth + 1` has an additive literal (K3).
                    if let sequence = unwrapped(only.expression).as(SequenceExprSyntax.self),
                       let parts = operands(Array(sequence.elements), joinedBy: arithmeticOperators) {
                        return parts.contains { isRuntimeValue($0) }
                    }
                    return isRuntimeValue(only.expression)
                }
                if type.first?.isUppercase == true { return false }   // a constructor isn't a runtime number
                // A function declared nowhere (`max`, `round`): runtime when its arguments are accepted.
                return call.arguments.allSatisfy { accepts($0.expression, rules.declarationContext(type: nil)) }
            }
            if initializedType(call) != nil { return false }   // `Theme.Palette()` is a constructor too (M3)
            guard let base = call.calledExpression.as(MemberAccessExprSyntax.self)?.base else { return false }
            // A static function on an external type (`UIFontMetrics.scale(…)`), or a method on a runtime value or
            // on a value of an external type (`label.sizeThatFits(…)`): runtime unless an argument is raw (L3, M1).
            if isTypeReference(base) { return !hasRawArgument(call) }
            return (hasExternalType(base) || isRuntimeValue(base)) && !hasRawArgument(call)
        }
        return false
    }

    /// The functions in `contextFiles` a call is judged by (L2, L6): those `NameTable.functionCandidates` finds,
    /// or, for an implicit-member call that isn't a raw member (`.cardTitle(compact:)` in a font position), the
    /// static functions of that name declared on one of `owners`, the position's types.
    private func contextFunctions(_ call: FunctionCallExprSyntax, owners: Set<String>) -> (signatures: [FunctionSignature], key: String)? {
        guard let member = implicitCallee(ExprSyntax(call)) else { return names.functionCandidates(for: call) }
        let name = member.declName.baseName.text
        guard name != "init", !rules.rawImplicitMembers.contains("." + name), !owners.isEmpty else { return nil }
        let found = names.staticFunctions(named: name, owners: owners)
        return found.isEmpty ? nil : (found, "static:\(owners.sorted().joined(separator: ",")).\(name)")
    }

    /// A function in `contextFiles` is judged by its results, the way a declaration is: accepted when every
    /// result is accepted in the position's context; a result derived from a parameter is runtime. The verdict
    /// is memoised per candidate set and context at every depth (L1, M9). A function re-entered while it is
    /// being judged is judged by its other returns: the re-entry itself counts as accepted, and every verdict
    /// that relied on it, short of the function's own, waits for the function to finish before it is memoised.
    private func functionsAccepted(_ functions: (signatures: [FunctionSignature], key: String), _ context: ValueContext) -> Bool {
        let memo = functions.key + "|" + context.key
        if let known = functionVerdicts[memo] { return known }
        if let depth = functionsInProgress[memo] {
            shallowestReentry = min(shallowestReentry, depth)
            return true
        }
        let depth = functionsInProgress.count
        let outer = shallowestReentry
        shallowestReentry = .max
        functionsInProgress[memo] = depth
        let result = functions.signatures.allSatisfy { signature in
            signature.results.map { $0.allSatisfy { accepts($0, context, path: ResolutionPath()) } } ?? true
        }
        functionsInProgress[memo] = nil
        if shallowestReentry >= depth {
            // Only this function, or ones it called, were re-entered: the verdict is final.
            functionVerdicts[memo] = result
            shallowestReentry = outer
        } else {
            shallowestReentry = min(outer, shallowestReentry)
        }
        return result
    }

    /// K4, in a numeric position, for a call to no function in `contextFiles`: a conversion of an accepted or
    /// runtime value (`CGFloat(index)`); a function declared nowhere (`min`, `max`), every argument of which is
    /// accepted, so a non-zero literal argument makes it raw; a static function on an external type or a method
    /// on a runtime value (`proxy.size.width.rounded()`) without a raw argument (L3).
    private func acceptsNumericCall(_ call: FunctionCallExprSyntax, _ context: ValueContext, path: ResolutionPath) -> Bool {
        if let type = constructedType(call) {
            if numericConstructorTypes.contains(type) {
                guard call.arguments.count == 1, let only = call.arguments.first else { return false }
                return accepts(only.expression, context, path: path) || isRuntimeValue(ExprSyntax(call))
            }
            if type.first?.isUppercase == true { return false }
            return call.arguments.allSatisfy { accepts($0.expression, context, path: path) }
        }
        if implicitCallee(ExprSyntax(call)) != nil || initializedType(call) != nil { return false }
        guard let base = call.calledExpression.as(MemberAccessExprSyntax.self)?.base else { return false }
        if isTypeReference(base) { return !hasRawArgument(call) }
        return (hasExternalType(base) || isRuntimeValue(base)) && !hasRawArgument(call)
    }

    /// L3, M2: an argument that makes a method or static call raw: a non-zero number literal, a raw-rooted value,
    /// a range of literals (`280...400`), or a name holding one. Implicit members (`.down`, `in: .local`,
    /// `forTextStyle: .body`) and closures pass.
    private func hasRawArgument(_ call: FunctionCallExprSyntax) -> Bool {
        call.arguments.contains { isRawChainArgument($0.expression, implicitMembersAreRaw: false) }
    }

    /// M1: a value whose type is declared outside `contextFiles` (`UILabel()`, `UIFontMetrics(…)`, `super` in a
    /// `UIView` subclass), so its methods compute runtime values. Number, geometry, colour and font values are
    /// design values themselves and are judged by what they hold.
    private func hasExternalType(_ base: ExprSyntax) -> Bool {
        guard let type = names.externalType(of: base) else { return false }
        return !rules.rawTypes.contains(type) && !rules.rawParameterTypes.contains(type) && !designValueTypes.contains(type)
    }

    /// A function in `contextFiles` is judged by its body, as a declaration is: runtime when every result is (J5).
    private func functionIsRuntime(_ functions: (signatures: [FunctionSignature], key: String)) -> Bool {
        if let known = runtimeFunctions[functions.key] { return known }
        runtimeFunctions[functions.key] = false   // a recursive function isn't runtime
        let result = functions.signatures.allSatisfy { signature in
            signature.results.map { $0.allSatisfy { isRuntimeValue($0) } } ?? true
        }
        runtimeFunctions[functions.key] = result
        return result
    }

    /// `Color.status(on)`: a call to a static function declared in `contextFiles` on a colour or font type whose
    /// results are accepted in a colour (or typography) context, so the member isn't a raw static member (L6).
    func isAcceptedHelperCall(_ member: MemberAccessExprSyntax) -> Bool {
        guard let call = member.parent?.as(FunctionCallExprSyntax.self), call.calledExpression.id == member.id,
              let functions = names.functionCandidates(for: call) else { return false }
        let type = member.base.map { withoutModule(compactText($0)) }
        return functionsAccepted(functions, rules.context(for: ["Font", "UIFont"].contains(type) ? .typography : .color))
    }

    private enum ChainVerdict { case clean, raw }

    /// For a colour followed by reads and calls: `.raw` when a chained call has a raw argument outside a
    /// rules.json position, else `.clean`. The root is a registry colour, `.clear` in any form (H9), or any
    /// other value accepted as a colour (M6): a name holding a token (`accent.opacity(…)`), or a call to a
    /// function in `contextFiles` returning tokens (`tint().opacity(…)`, `Color.status(on).opacity(…)`). Nil for
    /// anything that isn't such a chain, or whose root isn't accepted.
    private func registryChain(_ expr: ExprSyntax, path: ResolutionPath = ResolutionPath()) -> ChainVerdict? {
        var current = unwrapped(expr)
        var steps = 0
        var raw = false
        while true {
            let text = withoutModule(compactText(current))
            if steps > 0 {
                if registry.contains(text) || rules.colorValueLiterals.contains(text) { return raw ? .raw : .clean }
                if let accepted = acceptedColorRoot(current, path: path) { return accepted ? (raw ? .raw : .clean) : nil }
            }
            if let call = current.as(FunctionCallExprSyntax.self), constructedType(call) == nil,
               let base = call.calledExpression.as(MemberAccessExprSyntax.self)?.base {
                // A closure is never a raw value; an argument in a rules.json position reports itself (J3).
                let constrained = Set(constrainedArguments(of: call, implicitType: nil, rules: rules, names: names)
                    .flatMap { selectedArguments($0, in: call) }.map(\.id))
                raw = raw || call.arguments.contains { !constrained.contains($0.id) && isRawChainArgument($0.expression) }
                current = base
            } else if let member = current.as(MemberAccessExprSyntax.self), let base = member.base {
                current = base
            } else {
                return nil
            }
            steps += 1
        }
    }

    /// Whether a chain's root (M6) is accepted as a colour value, or nil when `expr` isn't a root of that kind,
    /// so the walk goes on: a name that resolves to declarations with values (not runtime ones, which could
    /// be views), or a call to a function in `contextFiles`.
    private func acceptedColorRoot(_ expr: ExprSyntax, path: ResolutionPath) -> Bool? {
        if nameChain(expr) != nil {
            guard let resolution = names.resolve(expr, rawTypes: rules.rawTypes),
                  !resolution.candidates.isEmpty, !resolution.candidates.allSatisfy(\.isRuntime) else { return nil }
        } else if let call = expr.as(FunctionCallExprSyntax.self) {
            guard contextFunctions(call, owners: colorRootContext.implicitOwners) != nil else { return nil }
        } else {
            return nil
        }
        return accepts(expr, colorRootContext, path: path)
    }

    /// The value a bridging constructor converts: the one argument of `UIColor(x)`, `Color(x)`,
    /// `Color(uiColor: x)`, `Color(cgColor: x)`, `Font(x)` or `UIFont(x)`. Nil for other calls.
    func bridgedArgument(_ call: FunctionCallExprSyntax) -> ExprSyntax? {
        guard let type = constructedType(call), colorAndFontTypes.contains(type), call.arguments.count == 1,
              let only = call.arguments.first, [nil, "uiColor", "cgColor", "nsColor"].contains(only.label?.text) else { return nil }
        return only.expression
    }

    /// A bridging constructor whose argument is accepted: `UIColor(Color.ds.x)` (G9). Any other colour or font
    /// constructor is raw whatever its arguments (G10).
    func isAcceptedBridge(_ call: FunctionCallExprSyntax) -> Bool {
        guard let argument = bridgedArgument(call), let type = constructedType(call) else { return false }
        let context = rules.context(for: ["Font", "UIFont"].contains(type) ? .typography : .color)
        return accepts(argument, context)
    }

    /// Whether an unannotated value is a number built by `Double(…)` or `Float(…)` (or an operation, branch or
    /// chain of one), which the declaration rule gates on reaching a constrained position (G12, H1). A
    /// `CGFloat(…)` is always judged.
    func isNumericRooted(_ value: ExprSyntax) -> Bool {
        let expr = unwrapped(value)
        if let branches = branchExpressions(expr) { return branches.contains { $0.map(isNumericRooted) ?? false } }
        if let sequence = expr.as(SequenceExprSyntax.self) { return sequence.elements.contains(where: isNumericRooted) }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            if let type = constructedType(call) { return ["Double", "Float"].contains(type) }
            return call.calledExpression.as(MemberAccessExprSyntax.self)?.base.map(isNumericRooted) ?? false
        }
        return expr.as(MemberAccessExprSyntax.self)?.base.map(isNumericRooted) ?? false
    }

    /// Ruling R6 (round 4): an argument of a call chained on a registry colour fails only when it is itself
    /// a raw constrained value: a non-zero number, a raw-rooted value (`CGFloat(13)`, `Color(red: …)`,
    /// `Color.red`, `Font.title`), an implicit member naming a raw colour or font (`.red`, `.title`), or a
    /// name whose value is one of those. Enum-like values (`.bottom`, `.all`, `Edge.Set.top`) pass.
    private func isRawChainArgument(_ value: ExprSyntax, implicitMembersAreRaw: Bool = true) -> Bool {
        let expr = unwrapped(value)
        func raw(_ next: ExprSyntax) -> Bool {
            isRawChainArgument(next, implicitMembersAreRaw: implicitMembersAreRaw)
        }
        if let branches = branchExpressions(expr) {
            return branches.contains { $0.map(raw) ?? false }
        }
        if let sequence = expr.as(SequenceExprSyntax.self) {
            if isRuntimeOperation(sequence) { return false }
            return sequence.elements.contains(where: raw)
        }
        if isNumberLiteral(expr) { return !isZero(expr) }
        if isRawRooted(expr) { return true }
        let root = callChainRoot(expr).root
        if let member = root.as(MemberAccessExprSyntax.self) ?? implicitCallee(root), member.base == nil {
            return implicitMembersAreRaw && rules.rawImplicitMembers.contains(compactText(member))
        }
        guard let resolution = names.resolve(expr, rawTypes: rules.rawTypes) else { return false }
        return resolution.candidates.contains { declaration in
            guard case .expressions(let values) = declaration.value,
                  rawArgumentsInProgress.insert(declaration.id).inserted else { return false }
            defer { rawArgumentsInProgress.remove(declaration.id) }
            return values.contains(where: raw)
        }
    }

    private func resolves(_ resolution: Resolution, _ context: ValueContext, path: ResolutionPath) -> Bool {
        let declarations = resolution.candidates
        // Declared nowhere in `contextFiles`: a runtime value such as a `GeometryProxy` member.
        if declarations.isEmpty { return true }
        // A view in a colour position (`.overlay(host.badge)`): its insides are checked where they stand.
        if context.skipsShapeRoots, declarations.allSatisfy(\.isView) { return true }
        // The key holds the resolved declarations, i.e. the scope the name resolved in.
        let key = ResolutionKey(name: resolution.name, isChain: resolution.isChain, context: context.key, scope: resolution.scopeKey)
        if path.isEmpty, let cached = cache[key] { return cached }
        resolutionCount += 1
        let outer = shallowestReentry
        shallowestReentry = .max
        defer { shallowestReentry = min(outer, shallowestReentry) }

        var candidates = declarations
        if path.names.contains(resolution.name) {
            // A bare name being resolved again is a cycle. A chain (`config.spacing` inside a `spacing`
            // getter) reaches the name's other declarations instead.
            guard resolution.isChain else { return false }
            candidates = declarations.filter { !path.declarations.contains($0.id) }
            if candidates.isEmpty { return false }
        }
        let result = candidates.allSatisfy { declaration in
            switch declaration.value {
            case .runtime:
                return true
            case .expressions(let values):
                let next = path.entering(resolution.name, declaration.id)
                return values.allSatisfy { accepts($0, context, path: next) }
            }
        }
        // Not cached when it re-entered a function still being judged around it (M9).
        if path.isEmpty, shallowestReentry >= functionsInProgress.count { cache[key] = result }
        return result
    }

    /// Whether each element's `label:` argument is accepted, for an array literal or a name resolving to
    /// arrays (`stops: myStops`).
    func acceptsElementArguments(_ expr: ExprSyntax, label: String, _ context: ValueContext) -> Bool {
        acceptsElementArguments(expr, label: label, context, resolving: [])
    }

    private func acceptsElementArguments(_ expr: ExprSyntax, label: String, _ context: ValueContext, resolving: Set<Int>) -> Bool {
        let expr = unwrapped(expr)
        if let array = expr.as(ArrayExprSyntax.self) {
            return array.elements.allSatisfy { acceptsElement($0.expression, label: label, context, resolving: resolving) }
        }
        return resolvedValues(expr, resolving) { value, next in acceptsElementArguments(value, label: label, context, resolving: next) }
    }

    /// Whether one element's `label:` argument is accepted: a call with that argument, or a name resolving to
    /// one (`stops: [stopA]`, ruling F8). An element that is neither isn't accepted.
    func acceptsElement(_ element: ExprSyntax, label: String, _ context: ValueContext, resolving: Set<Int> = []) -> Bool {
        let expr = unwrapped(element)
        if let call = expr.as(FunctionCallExprSyntax.self) {
            // A stop built by a function the checker can't read is left to that function.
            return call.arguments.first { $0.label?.text == label }.map { accepts($0.expression, context) } ?? true
        }
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map { acceptsElement($0, label: label, context, resolving: resolving) } ?? false }
        }
        guard names.resolve(expr, rawTypes: rules.rawTypes) != nil else { return false }
        return resolvedValues(expr, resolving) { value, next in acceptsElement(value, label: label, context, resolving: next) }
    }

    /// Applies `check` to every value a name resolves to; a runtime value or an unknown name passes, a cycle fails.
    private func resolvedValues(_ expr: ExprSyntax, _ resolving: Set<Int>, _ check: (ExprSyntax, Set<Int>) -> Bool) -> Bool {
        guard let resolution = names.resolve(expr, rawTypes: rules.rawTypes) else { return true }
        return resolution.candidates.allSatisfy { declaration in
            guard !resolving.contains(declaration.id) else { return false }
            guard case .expressions(let values) = declaration.value else { return true }
            return values.allSatisfy { check($0, resolving.union([declaration.id])) }
        }
    }

    /// Whether a value is, or is a chain, operation or branch rooted in, a raw value:
    /// `Color(…)`/`UIColor(…)`/`Font(…)`/`UIFont(…)`/`EdgeInsets(…)` with a non-accepted argument,
    /// `CGFloat(<non-zero number literal>)`, or a static colour or font member (`Color.red`, `Font.title`).
    func isRawRooted(_ value: ExprSyntax) -> Bool {
        let expr = unwrapped(value)
        if let branches = branchExpressions(expr) {
            return branches.contains { $0.map(isRawRooted) ?? false }
        }
        if let sequence = expr.as(SequenceExprSyntax.self) {
            if isRuntimeOperation(sequence) { return false }
            return sequence.elements.contains(where: isRawRooted)
        }
        // A registry colour chain with a raw argument (`Color.ds.x.opacity(0.5)`, H10).
        if registryChain(expr) == .raw { return true }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            if let type = constructedType(call) {
                // `CGFloat(13)`, `Double(0.5)`, `Float(2)`: a number literal in disguise (G4).
                if numericConstructorTypes.contains(type) {
                    return call.arguments.count == 1 && call.arguments.first.map { isNumberLiteral($0.expression) && !isZero($0.expression) } == true
                }
                // A colour or font constructor is raw whatever its arguments, unless it bridges an accepted value (G10).
                if colorAndFontTypes.contains(type) { return !isAcceptedBridge(call) }
                if rules.rawTypes.contains(type) {
                    let valueContext = rules.declarationContext(type: type)
                    return call.arguments.contains { !accepts($0.expression, valueContext) }
                }
            }
            guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
            return isRawRooted(ExprSyntax(member))
        }
        if let member = expr.as(MemberAccessExprSyntax.self) {
            if let text = rawStaticMember(member, of: colorAndFontTypes) {
                if isAcceptedHelperCall(member) { return false }
                return !rules.declarationContext(type: nil).literals.contains(text)
            }
            return member.base.map(isRawRooted) ?? false
        }
        return false
    }

    /// Rulings R2, F1, F2: whether a value written to a parameter or property of one of `types` is raw: a
    /// non-zero number literal, a raw-rooted value, an implicit `.init(…)` with a non-accepted argument, or an
    /// implicit member the type doesn't allow (`.red` for `Color`; `.primary` too, outside `ShapeStyle`, F6).
    func isRawArgument(_ value: ExprSyntax, types: Set<String>) -> Bool {
        let expr = unwrapped(value)
        // `.constant(x)` / `Binding.constant(x)` into a `Binding<T>` is `x` passed as a `T` (H11).
        if let inner = constantBindingValue(expr) { return isRawArgument(inner, types: types) }
        if let branches = branchExpressions(expr) {
            return branches.contains { $0.map { isRawArgument($0, types: types) } ?? false }
        }
        if let sequence = expr.as(SequenceExprSyntax.self) {
            if isRuntimeOperation(sequence) { return false }
            return sequence.elements.contains { isRawArgument($0, types: types) }
        }
        if isNumberLiteral(expr) { return !isZero(expr) }
        // A registry colour chain is raw wherever it is passed when a chained call has a raw argument (G11).
        if let verdict = registryChain(expr) { return verdict == .raw }
        if isRawRooted(expr) { return true }
        // An implicit gradient (`.linearGradient(…)`): its colours are checked by the gradient rule (G3).
        if let root = callChainRoot(expr).root.as(FunctionCallExprSyntax.self), implicitCallee(ExprSyntax(root)) != nil,
           let name = root.calleeName, rules.checksOwnColors(name) {
            return false
        }
        let valueContext = rules.declarationContext(type: types.count == 1 ? types.first : nil)
        if let call = expr.as(FunctionCallExprSyntax.self), let member = call.calledExpression.as(MemberAccessExprSyntax.self),
           member.base == nil, member.declName.baseName.text == "init" {
            return call.arguments.contains { !accepts($0.expression, valueContext) }
        }
        // Implicit members are checked only when every candidate type has an allowance; the strictest applies.
        let allowances = types.compactMap(rules.implicitMembersAllowed(forParameter:))
        guard !types.isEmpty, allowances.count == types.count, let first = allowances.first else { return false }
        return isRawImplicitMember(expr, allowed: allowances.dropFirst().reduce(first) { $0.intersection($1) }, types: types)
    }

    /// A value rooted in an implicit member outside `allowed` (`.red`, `.systemBackground`,
    /// `.red.withAlphaComponent(0.5)`), or an implicit `.init(…)` with a non-accepted argument. An implicit call
    /// to a static function declared in `contextFiles` on one of `types` is judged by its results (L6).
    func isRawImplicitMember(_ value: ExprSyntax, allowed: Set<String>, types: Set<String> = []) -> Bool {
        let root = callChainRoot(unwrapped(value)).root
        if let call = root.as(FunctionCallExprSyntax.self) {
            guard let member = call.calledExpression.as(MemberAccessExprSyntax.self), member.base == nil else { return false }
            if member.declName.baseName.text == "init" {
                return call.arguments.contains { !accepts($0.expression, rules.declarationContext(type: nil)) }
            }
            if let functions = contextFunctions(call, owners: types) {
                return !functionsAccepted(functions, rules.declarationContext(type: types.count == 1 ? types.first : nil))
            }
            return true
        }
        guard let member = root.as(MemberAccessExprSyntax.self), member.base == nil else { return false }
        return !allowed.contains(compactText(member))
    }
}

/// The names and declarations being resolved, outermost first.
private struct ResolutionPath {
    var names: Set<String> = []
    var declarations: Set<Int> = []

    var isEmpty: Bool { names.isEmpty }

    func entering(_ name: String, _ declaration: Int) -> ResolutionPath {
        ResolutionPath(names: names.union([name]), declarations: declarations.union([declaration]))
    }
}

private struct ResolutionKey: Hashable {
    let name: String
    let isChain: Bool
    let context: String
    /// The scope the name resolved in (`Resolution.scopeKey`), which fixes the candidate set.
    let scope: String
}

let colorAndFontTypes: Set<String> = ["Color", "UIColor", "Font", "UIFont"]
/// External value types that hold design numbers, so a method on one is judged by its value, not as a runtime
/// object's (M1).
let designValueTypes: Set<String> = ["Float", "Int", "TimeInterval", "CGSize", "CGPoint", "CGRect", "CGVector",
                                     "UIEdgeInsets", "NSDirectionalEdgeInsets", "Angle"]
/// Number types whose one-literal constructor (`Double(0.5)`) is a raw number (G4).
let numericConstructorTypes: Set<String> = ["CGFloat", "Double", "Float"]

let arithmeticOperators: Set<String> = ["+", "-", "*", "/", "%"]

/// The parts of a sequence between operators in `separators` (`a ?? b + c` → `[a]`, `[b, +, c]`), or nil
/// when there are none.
func split(_ elements: [ExprSyntax], at separators: Set<String>) -> [[ExprSyntax]]? {
    var parts: [[ExprSyntax]] = [[]]
    for element in elements {
        if let op = element.as(BinaryOperatorExprSyntax.self), separators.contains(op.operator.text) {
            parts.append([])
        } else {
            parts[parts.count - 1].append(element)
        }
    }
    return parts.count > 1 && parts.allSatisfy { !$0.isEmpty } ? parts : nil
}

/// The operands of a sequence whose every operator is in `operators` (`a ?? b ?? c`, `w / 3 * 2`), or nil.
func operands(_ elements: [ExprSyntax], joinedBy operators: Set<String>) -> [ExprSyntax]? {
    guard elements.count >= 3, elements.count % 2 == 1 else { return nil }
    let joins = stride(from: 1, to: elements.count, by: 2).map { elements[$0] }
    guard joins.allSatisfy({ $0.as(BinaryOperatorExprSyntax.self).map { operators.contains($0.operator.text) } ?? false }) else { return nil }
    return stride(from: 0, to: elements.count, by: 2).map { elements[$0] }
}

extension Acceptance {
    /// Arithmetic with a runtime operand: a runtime value everywhere (H2).
    func isRuntimeOperation(_ sequence: SequenceExprSyntax) -> Bool {
        arithmeticIsRuntime(Array(sequence.elements)) ?? false
    }
}

/// A type name used as a value: `CardLayout`, `Theme.Metrics` (its last component is capitalised).
func isTypeReference(_ expr: ExprSyntax) -> Bool {
    guard let chain = nameChain(expr), let last = chain.last, last != "Self" else { return false }
    return last.first?.isUppercase == true
}

/// The `x` of `.constant(x)` or `Binding.constant(x)`.
func constantBindingValue(_ expr: ExprSyntax) -> ExprSyntax? {
    guard let call = expr.as(FunctionCallExprSyntax.self), call.calleeName == "constant", call.arguments.count == 1,
          let only = call.arguments.first, only.label == nil,
          let member = call.calledExpression.as(MemberAccessExprSyntax.self),
          member.base.map({ compactText($0) == "Binding" }) ?? true else { return nil }
    return only.expression
}

// MARK: - Syntax helpers shared by the rules

/// The implicit member a call is made on: `.system` in `.system(size: 13)`.
private func implicitCallee(_ expr: ExprSyntax) -> MemberAccessExprSyntax? {
    guard let member = expr.as(FunctionCallExprSyntax.self)?.calledExpression.as(MemberAccessExprSyntax.self),
          member.base == nil else { return nil }
    return member
}

/// Zero in any form: `0`, `0.0`, `-0`, `.zero`, `CGFloat.zero`, `CGFloat(0)` (ruling R3).
func isZero(_ value: ExprSyntax) -> Bool {
    var expr = unwrapped(value)
    if let prefix = expr.as(PrefixOperatorExprSyntax.self), prefix.operator.text == "-" { expr = prefix.expression }
    if let integer = expr.as(IntegerLiteralExprSyntax.self) { return integer.representedLiteralValue == 0 }
    if let float = expr.as(FloatLiteralExprSyntax.self) { return float.representedLiteralValue == 0 }
    if [".zero", "CGFloat.zero", "Double.zero", "CGSize.zero"].contains(withoutModule(compactText(expr))) { return true }
    if let call = expr.as(FunctionCallExprSyntax.self), ["CGFloat", "Double"].contains(constructedType(call)),
       call.arguments.count == 1, let only = call.arguments.first {
        return isZero(only.expression)
    }
    return false
}

/// An integer or floating-point literal, possibly negated.
func isNumberLiteral(_ value: ExprSyntax) -> Bool {
    var expr = unwrapped(value)
    if let prefix = expr.as(PrefixOperatorExprSyntax.self), prefix.operator.text == "-" { expr = prefix.expression }
    return expr.is(IntegerLiteralExprSyntax.self) || expr.is(FloatLiteralExprSyntax.self)
}

/// The branches of a ternary, `if` or `switch` expression, or nil when `expr` doesn't branch. A branch
/// that isn't a single expression (or a missing `else`) is nil, and no rule accepts it. A branch that
/// never returns (`fatalError(…)`, `preconditionFailure(…)`) yields no value, so it is left out.
func branchExpressions(_ expr: ExprSyntax) -> [ExprSyntax?]? {
    let branches: [ExprSyntax?]
    if let ternary = expr.as(TernaryExprSyntax.self) {
        branches = [ternary.thenExpression, ternary.elseExpression]
    } else if let sequence = expr.as(SequenceExprSyntax.self), let found = ternaryBranches(Array(sequence.elements)) {
        branches = found
    } else if let ifExpr = expr.as(IfExprSyntax.self) {
        branches = ifBranches(ifExpr)
    } else if let switchExpr = expr.as(SwitchExprSyntax.self) {
        let cases: [ExprSyntax?] = switchExpr.cases.map { element in
            guard case .switchCase(let switchCase) = element else { return nil }
            return singleExpression(switchCase.statements)
        }
        branches = cases.isEmpty ? [nil] : cases
    } else {
        return nil
    }
    return branches.filter { !neverReturns($0) }
}

private func neverReturns(_ branch: ExprSyntax?) -> Bool {
    guard let call = branch.flatMap({ unwrapped($0).as(FunctionCallExprSyntax.self) }),
          call.calledExpression.is(DeclReferenceExprSyntax.self) else { return false }
    return ["fatalError", "preconditionFailure"].contains(call.calleeName)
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
        } else if let optional = expr.as(OptionalChainingExprSyntax.self) {
            expr = optional.expression   // `theme?` in `theme?.gap` (H8)
        } else if let forced = expr.as(ForceUnwrapExprSyntax.self) {
            expr = forced.expression     // `model!` (H8)
        } else {
            return expr
        }
    }
}

/// The names of a pure name chain (`a`, `a.b.c`, `self.x`, `SwiftUI.Color.red`), or nil for anything
/// with a call, subscript or implicit member in it.
func nameChain(_ expr: ExprSyntax) -> [String]? {
    let expr = unwrapped(expr)
    if expr.is(SuperExprSyntax.self) { return ["super"] }   // `super.f()`, `super.x` (M7)
    if let ref = expr.as(DeclReferenceExprSyntax.self), ref.argumentNames == nil {
        var name = bareName(ref.baseName.text)
        // `$level` is the binding to `level` (H1).
        if name.hasPrefix("$"), name.dropFirst().first?.isLetter == true { name.removeFirst() }
        return [name]
    }
    guard let member = expr.as(MemberAccessExprSyntax.self), member.declName.argumentNames == nil,
          let base = member.base, let chain = nameChain(base) else { return nil }
    return chain + [bareName(member.declName.baseName.text)]
}

/// The name a name chain resolves by (its final name) and whether it has more than one part. Chains
/// rooted in a raw type (`Color.red`) or the generated `DS` namespace aren't names; only the registry
/// and the allowed literals accept them.
func referencedName(_ expr: ExprSyntax, rawTypes: Set<String>) -> (name: String, isChain: Bool)? {
    guard var chain = nameChain(expr) else { return nil }
    if chain.count > 1, frameworkModules.contains(chain[0]) { chain.removeFirst() }
    guard let first = chain.first, let last = chain.last else { return nil }
    if chain.count == 1 { return ["self", "Self", "super"].contains(first) ? nil : (last, false) }
    return rawTypes.contains(first) || first == "DS" ? nil : (last, true)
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

/// The simple name of the type a call initializes (`Card` for `Card(…)`, `Card.init(…)`, `Theme.Card(…)`),
/// or nil for a function call.
func initializedType(_ call: FunctionCallExprSyntax) -> String? {
    if let type = constructedType(call), type.first?.isUppercase == true {
        return type.split(separator: ".").last.map(String.init)
    }
    guard let name = call.calleeName, name.first?.isUppercase == true,
          let member = call.calledExpression.as(MemberAccessExprSyntax.self), member.base != nil else { return nil }
    return name
}

/// `EdgeInsets(…)`, `EdgeInsets.init(…)` or, in a length position, `.init(…)`.
func isGeometryConstructor(_ call: FunctionCallExprSyntax) -> Bool {
    if ["CGSize", "CGPoint"].contains(constructedType(call)) { return true }
    guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
    return member.base == nil && member.declName.baseName.text == "init"
}

func isInsetsConstructor(_ call: FunctionCallExprSyntax) -> Bool {
    if ["EdgeInsets", "UIEdgeInsets", "NSDirectionalEdgeInsets"].contains(constructedType(call)) { return true }
    guard let member = call.calledExpression.as(MemberAccessExprSyntax.self) else { return false }
    return member.base == nil && member.declName.baseName.text == "init"
}

/// Walks a chain made only of calls (`a(…).b(…).c(…)`) down to its root: the first call that isn't made
/// on a value (`RoundedRectangle(…)`, `.linearGradient(…)`), or the non-call value the first call is made
/// on (`Color.ds.x` in `Color.ds.x.opacity(0.5)`), with the calls walked, outermost first.
func callChainRoot(_ expr: ExprSyntax) -> (root: ExprSyntax, calls: [FunctionCallExprSyntax]) {
    var current = expr
    var calls: [FunctionCallExprSyntax] = []
    while let call = current.as(FunctionCallExprSyntax.self), constructedType(call) == nil,
          let base = withoutGenerics(call.calledExpression).as(MemberAccessExprSyntax.self)?.base {
        calls.append(call)
        current = base
    }
    return (current, calls)
}

private func withoutGenerics(_ expr: ExprSyntax) -> ExprSyntax {
    expr.as(GenericSpecializationExprSyntax.self)?.expression ?? expr
}

/// The name an assignment targets: `accessibilityLabel` in `x.accessibilityLabel = …` or `accessibilityLabel = …`.
func assignedName(_ expr: ExprSyntax) -> String? {
    if let ref = expr.as(DeclReferenceExprSyntax.self) { return ref.baseName.text }
    return expr.as(MemberAccessExprSyntax.self)?.declName.baseName.text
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
