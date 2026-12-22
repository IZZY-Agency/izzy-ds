import SwiftParser
import SwiftSyntax

/// The string rules of spec §7.3: `ios/text-verbatim`, `ios/text-unlocalized` and `ios/a11y-unlocalized`.
func stringRuleFindings(_ context: FileContext) -> [Finding] {
    let visitor = StringRuleVisitor(context)
    visitor.walk(context.source.tree)
    return visitor.findings
}

private let localizedTypes: Set<String> = ["LocalizedStringKey", "LocalizedStringResource"]
private let accessibilityStrings: Set<String> = ["accessibilityLabel", "accessibilityHint"]

private final class StringRuleVisitor: SyntaxVisitor {
    let context: FileContext
    var findings: [Finding] = []

    init(_ context: FileContext) {
        self.context = context
        super.init(viewMode: .sourceAccurate)
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        let name = node.calleeName
        if name == "Text" {
            if isVerbatimText(node) {
                findings.append(context.source.finding("ios/text-verbatim", at: node) { _ in
                    "Text(verbatim:) bypasses the String Catalog; pass a localised key instead (spec §7.3)"
                })
            } else if node.arguments.count == 1, let only = node.firstUnlabeled, let why = unlocalized(only.expression) {
                findings.append(context.source.finding("ios/text-unlocalized", at: node) { snippet in
                    "\"\(snippet)\" shows a string that isn't localised; use String(localized:), a LocalizedStringKey or a LocalizedStringResource (spec §7.3)"
                        + (why.map { "; \($0.name) \($0.isCertain ? "is judged by its declaration" : "may refer to the declaration") at \($0.declaration.file):\($0.declaration.line), which isn't typed LocalizedStringKey or LocalizedStringResource" } ?? "")
                })
            }
        } else if let name, accessibilityStrings.contains(name), let argument = node.firstUnlabeled?.expression {
            // A SwiftUI literal resolves to the `LocalizedStringKey` overload, so it passes.
            if !isLocalizedOrText(argument) { findings.append(accessibilityFinding(argument)) }
        }
        return .visitChildren
    }

    /// UIKit `x.accessibilityLabel = …` / `accessibilityHint = …` is a plain `String` property, so a
    /// hard-coded string assigned to it (`"Close"`, `on ? "On" : "Off"`, `"Hi " + name`) bypasses the catalog.
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        if elements.count >= 3, elements[1].is(AssignmentExprSyntax.self),
           let target = assignedName(elements[0]), accessibilityStrings.contains(target),
           isHardCoded(Array(elements[2...])) {
            findings.append(accessibilityFinding(node))
        }
        return .visitChildren
    }

    private func accessibilityFinding(_ node: some SyntaxProtocol) -> Finding {
        context.source.finding("ios/a11y-unlocalized", at: node) { snippet in
            "\"\(snippet)\" is an accessibility string that bypasses the String Catalog; use a literal key or String(localized:) (spec §7.3)"
        }
    }

    /// Whether an accessibility argument is localised or, branch by branch, a `Text` call, which the Text rule
    /// checks once where it stands.
    private func isLocalizedOrText(_ expr: ExprSyntax) -> Bool {
        let expr = unwrapped(expr)
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map(isLocalizedOrText) ?? false }
        }
        return expr.as(FunctionCallExprSyntax.self)?.calleeName == "Text" || isLocalized(expr)
    }

    /// Whether `Text(expr)` shows a localised string.
    private func isLocalized(_ expr: ExprSyntax) -> Bool {
        unlocalized(expr) == nil
    }

    /// Nil when `Text(expr)` shows a localised string; otherwise `.some`, holding the name and the declaration that
    /// decided when a name's declaration did (#148), so the finding can name it.
    private func unlocalized(_ expr: ExprSyntax) -> Unlocalized?? {
        isLocalizedForm(expr) ? nil : .some(decidingDeclaration(expr))
    }

    /// The first declaration, in file and line order, that keeps a name in `expr` (or in one of its branches) from
    /// being localised.
    private func decidingDeclaration(_ expr: ExprSyntax) -> Unlocalized? {
        let expr = unwrapped(expr)
        if let branches = branchExpressions(expr) {
            return branches.lazy.compactMap { $0.flatMap { self.isLocalizedForm($0) ? nil : self.decidingDeclaration($0) } }.first
        }
        guard let name = finalName(expr) else { return nil }
        let referents = context.names.referents(of: expr, in: context.source.path)
        let unsafe = referents.declarations.filter { !isLocalizedDeclaration($0) }
        return unsafe.min { ($0.file, $0.line) < ($1.file, $1.line) }.map { Unlocalized(name: name, declaration: $0, isCertain: referents.isCertain) }
    }

    private func isLocalizedDeclaration(_ declaration: Declaration) -> Bool {
        declaration.annotation.map(localizedTypes.contains) ?? false
    }

    private func isLocalizedForm(_ expr: ExprSyntax) -> Bool {
        let expr = unwrapped(expr)
        // A literal is a `LocalizedStringKey`, unless it is only interpolation (`"\(name)"`).
        if let literal = expr.as(StringLiteralExprSyntax.self) {
            var hasText = false, hasInterpolation = false
            for segment in literal.segments {
                switch segment {
                case .stringSegment(let text): hasText = hasText || !text.content.text.isEmpty
                case .expressionSegment: hasInterpolation = true
                }
            }
            return hasText || !hasInterpolation
        }
        // `.welcomeTitle`: a String Catalog symbol Xcode generates.
        if let member = expr.as(MemberAccessExprSyntax.self), member.base == nil { return true }
        // A ternary, `if` or `switch` of literals is a `LocalizedStringKey` too (verified in the macOS 27 SDK).
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map(isLocalizedForm) ?? false }
        }
        if let call = expr.as(FunctionCallExprSyntax.self) {
            switch call.calleeName {
            case "String"?, "AttributedString"?: return call.arguments.first?.label?.text == "localized"
            case let name? where localizedTypes.contains(name): return true
            // `Text(Image(…))` shows an image, not a string (spec §7.3 flags non-literal strings).
            case "Image"?: return true
            default: return false
            }
        }
        // A name: every declaration it can refer to must be localised (#148).
        if finalName(expr) != nil {
            let referents = context.names.referents(of: expr, in: context.source.path).declarations
            return !referents.isEmpty && referents.allSatisfy(isLocalizedDeclaration)
        }
        return false
    }
}

/// A name `Text` shows, and the declaration of it that isn't localised.
private struct Unlocalized {
    let name: String
    let declaration: Declaration
    /// False when the checker couldn't resolve the name and the declaration is one it may refer to.
    let isCertain: Bool
}

/// Whether an assigned value (a sequence's operands) is a string literal, or a ternary or concatenation
/// with one as a branch or operand. A literal passed to a call (`NSLocalizedString("x", …)`) doesn't count.
private func isHardCoded(_ elements: [ExprSyntax]) -> Bool {
    if elements.count == 1 {
        let expr = unwrapped(elements[0])
        if expr.is(StringLiteralExprSyntax.self) { return true }
        if let sequence = expr.as(SequenceExprSyntax.self) { return isHardCoded(Array(sequence.elements)) }
        return branchExpressions(expr)?.contains { $0.map { isHardCoded([$0]) } ?? false } ?? false
    }
    if let index = elements.firstIndex(where: { $0.is(UnresolvedTernaryExprSyntax.self) }) {
        let then = elements[index].cast(UnresolvedTernaryExprSyntax.self).thenExpression
        return isHardCoded([then]) || isHardCoded(Array(elements[(index + 1)...]))
    }
    return elements.contains { !$0.is(BinaryOperatorExprSyntax.self) && isHardCoded([$0]) }
}

private func isVerbatimText(_ call: FunctionCallExprSyntax) -> Bool {
    call.arguments.first?.label?.text == "verbatim"
}

/// The final name of an identifier or member access: `title` in `title`, `item.title` and `self.title`.
private func finalName(_ expr: ExprSyntax) -> String? {
    if let ref = expr.as(DeclReferenceExprSyntax.self), ref.argumentNames == nil { return bareName(ref.baseName.text) }
    if let member = expr.as(MemberAccessExprSyntax.self), member.declName.argumentNames == nil {
        return bareName(member.declName.baseName.text)
    }
    return nil
}
