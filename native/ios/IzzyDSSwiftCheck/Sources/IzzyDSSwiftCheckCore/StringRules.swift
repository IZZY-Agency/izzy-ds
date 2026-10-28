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
            } else if node.arguments.count == 1, let only = node.firstUnlabeled, !isLocalized(only.expression) {
                findings.append(context.source.finding("ios/text-unlocalized", at: node) { snippet in
                    "\"\(snippet)\" shows a string that isn't localised; use String(localized:), a LocalizedStringKey or a LocalizedStringResource (spec §7.3)"
                })
            }
        } else if let name, accessibilityStrings.contains(name), let argument = node.firstUnlabeled?.expression {
            // A SwiftUI literal resolves to the `LocalizedStringKey` overload, so it passes. A `Text`
            // other than `Text(verbatim:)` is checked by the Text rule where it stands.
            let flagged: Bool
            if let text = unwrapped(argument).as(FunctionCallExprSyntax.self), text.calleeName == "Text" {
                flagged = isVerbatimText(text)
            } else {
                flagged = !isLocalized(argument)
            }
            if flagged { findings.append(accessibilityFinding(argument)) }
        }
        return .visitChildren
    }

    /// UIKit `x.accessibilityLabel = "…"` / `accessibilityHint = "…"`: a plain `String` property.
    override func visit(_ node: SequenceExprSyntax) -> SyntaxVisitorContinueKind {
        let elements = Array(node.elements)
        if elements.count == 3, elements[1].is(AssignmentExprSyntax.self), elements[2].is(StringLiteralExprSyntax.self),
           let target = assignedName(elements[0]), accessibilityStrings.contains(target) {
            findings.append(accessibilityFinding(node))
        }
        return .visitChildren
    }

    private func accessibilityFinding(_ node: some SyntaxProtocol) -> Finding {
        context.source.finding("ios/a11y-unlocalized", at: node) { snippet in
            "\"\(snippet)\" is an accessibility string that bypasses the String Catalog; use a literal key or String(localized:) (spec §7.3)"
        }
    }

    /// Whether `Text(expr)` shows a localised string.
    private func isLocalized(_ expr: ExprSyntax) -> Bool {
        let expr = unwrapped(expr)
        if expr.is(StringLiteralExprSyntax.self) { return true }
        // A ternary, `if` or `switch` of literals is a `LocalizedStringKey` too (verified in the macOS 27 SDK).
        if let branches = branchExpressions(expr) {
            return branches.allSatisfy { $0.map(isLocalized) ?? false }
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
        if let name = finalName(expr) {
            return context.names.isDeclared(name, onlyAs: localizedTypes)
        }
        return false
    }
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

private func assignedName(_ expr: ExprSyntax) -> String? {
    if let ref = expr.as(DeclReferenceExprSyntax.self) { return ref.baseName.text }
    return expr.as(MemberAccessExprSyntax.self)?.declName.baseName.text
}
