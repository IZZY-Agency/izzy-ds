import Foundation
import SwiftSyntax

// `scan` (Plan 5 Task 9): the design values an existing project's Swift sources hold as literals, for `izzy-ds adopt
// --scan`. A value is reported only when its literal is read in full; anything that holds a number literal but can't be
// read exactly (a negative number, an expression, a hex or exponent literal, a colour space other than sRGB or Display
// P3, a component outside 0…1, a colour changed by `.opacity(…)`) is listed in `skipped` with its line and reason. A
// file that doesn't parse gives no values at all (`syntaxError` is the line of its first error): swift-syntax recovers
// from errors, and a value read from a recovered tree may not be the one the author wrote. (`check` has no such rule: it
// reports on the recovered tree.)

/// What the adapter sends on stdin (`scan --request -`). Only these three keys are accepted.
public struct ScanRequest: Codable, Equatable, Sendable {
    public var version: Int
    /// Absolute repo root. `files` are relative to it.
    public var root: String
    /// Repo-relative POSIX paths of the Swift files to scan.
    public var files: [String]

    public init(version: Int, root: String, files: [String]) {
        self.version = version
        self.root = root
        self.files = files
    }
}

/// A colour literal's components as written: `colorSpace` is `srgb` or `display-p3`; components and alpha are 0…1.
public struct ScanColor: Codable, Equatable, Sendable {
    public var colorSpace: String
    /// red, green, blue
    public var components: [Double]
    public var alpha: Double

    public init(colorSpace: String, components: [Double], alpha: Double) {
        self.colorSpace = colorSpace
        self.components = components
        self.alpha = alpha
    }
}

/// One literal value. A `dimension` carries `value` (`13px`); a `color` carries `color`, which the adapter turns into hex
/// with the kit's own colour code.
public struct ScanValue: Codable, Equatable, Sendable {
    /// `color` or `dimension`
    public var type: String
    /// `color`, `spacing`, `size`, `radius` or `font size`
    public var context: String
    /// 1-based line of the literal (of the call, for a colour)
    public var line: Int
    public var value: String?
    public var color: ScanColor?

    public init(type: String, context: String, line: Int, value: String? = nil, color: ScanColor? = nil) {
        self.type = type
        self.context = context
        self.line = line
        self.value = value
        self.color = color
    }
}

/// A literal that was found but not read, and why.
public struct ScanSkip: Codable, Equatable, Sendable {
    public var line: Int
    public var reason: String
    /// The expression, trimmed
    public var snippet: String

    public init(line: Int, reason: String, snippet: String) {
        self.line = line
        self.reason = reason
        self.snippet = snippet
    }
}

/// The answer for one file.
public struct ScanFile: Codable, Equatable, Sendable {
    /// In source order.
    public var values: [ScanValue]
    /// In source order.
    public var skipped: [ScanSkip]
    /// Comments that contain `swiftlint:disable` (any modifier), counted as `check` reports them.
    public var disableComments: Int
    /// `import UIKit` plus a class that inherits from a UIKit view or view controller.
    public var uikitView: Bool
    /// The line of the first syntax error; when set, `values` and `skipped` are empty.
    public var syntaxError: Int?
    /// Why the file was not scanned (it can't be read, or it isn't valid UTF-8); when set, nothing else is read from it.
    public var error: String?

    public init(values: [ScanValue], skipped: [ScanSkip], disableComments: Int, uikitView: Bool, syntaxError: Int? = nil,
                error: String? = nil) {
        self.values = values
        self.skipped = skipped
        self.disableComments = disableComments
        self.uikitView = uikitView
        self.syntaxError = syntaxError
        self.error = error
    }
}

/// What `scan` writes to stdout: one entry per requested file, keyed by the path exactly as requested.
public struct ScanResponse: Codable, Equatable, Sendable {
    public var version: Int
    public var files: [String: ScanFile]

    public init(version: Int, files: [String: ScanFile]) {
        self.version = version
        self.files = files
    }
}

public func runScan(_ request: ScanRequest) throws -> ScanResponse {
    guard request.version == protocolVersion else {
        throw CheckError("malformed request: version \(request.version) isn't supported (expected \(protocolVersion))")
    }
    guard request.root.hasPrefix("/") else { throw CheckError("malformed request: root must be an absolute path") }
    for file in request.files
    where file.isEmpty || file.hasPrefix("/") || file.split(separator: "/", omittingEmptySubsequences: false).contains("..") {
        throw CheckError("malformed request: \"\(file)\" isn't a repo-relative path")
    }
    var files: [String: ScanFile] = [:]
    for path in request.files where files[path] == nil {
        files[path] = scanFile(root: request.root, path: path)
    }
    return ScanResponse(version: protocolVersion, files: files)
}

/// The whole `scan` subcommand on bytes: request JSON in, response JSON out. An unknown key is refused.
public func runScan(requestData: Data) throws -> Data {
    if let object = try? JSONSerialization.jsonObject(with: requestData) as? [String: Any] {
        let allowed: Set<String> = ["version", "root", "files"]
        if let extra = object.keys.sorted().first(where: { !allowed.contains($0) }) {
            throw CheckError("malformed request: unknown key \"\(extra)\"")
        }
    }
    let request: ScanRequest
    do {
        request = try JSONDecoder().decode(ScanRequest.self, from: requestData)
    } catch let error as DecodingError {
        throw CheckError("malformed request: \(describe(error))")
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(runScan(request)) + Data("\n".utf8)
}

/// One requested file: read and decoded strictly as UTF-8 (`check` decodes leniently; a replaced byte could hide what
/// the author wrote). A file that can't be read or decoded is its own answer, never the run's failure.
func scanFile(root: String, path: String) -> ScanFile {
    let data: Data
    do {
        data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent(path))
    } catch {
        let reason = error.localizedDescription.split(whereSeparator: \.isNewline).joined(separator: " ")
        return ScanFile(values: [], skipped: [], disableComments: 0, uikitView: false, error: "it can't be read (\(reason))")
    }
    guard let text = String(data: data, encoding: .utf8) else {
        return ScanFile(values: [], skipped: [], disableComments: 0, uikitView: false, error: "it isn't valid UTF-8")
    }
    return scanFile(SourceFile(path: path, text: text))
}

func scanFile(_ source: SourceFile) -> ScanFile {
    let disables = suppressionFindings(source).count
    let uikit = isUIKitViewFile(source.tree)
    if source.tree.hasError {
        let finder = FirstErrorFinder(viewMode: .all)
        finder.walk(source.tree)
        let line = source.line(at: finder.earliest ?? source.tree.endPosition)
        return ScanFile(values: [], skipped: [], disableComments: disables, uikitView: uikit, syntaxError: line)
    }
    let visitor = LiteralScanner(source: source)
    visitor.walk(source.tree)
    let values = visitor.values.sorted { $0.0 < $1.0 }.map(\.1)
    let skipped = visitor.skipped.sorted { $0.0 < $1.0 }.map(\.1)
    return ScanFile(values: values, skipped: skipped, disableComments: disables, uikitView: uikit)
}

// MARK: - syntax errors

/// The earliest position of any parse error: unexpected nodes, missing tokens, and the lexer's own diagnostics, which sit
/// on a token at an offset from its leading trivia (an unterminated block comment is reported where it opens).
private final class FirstErrorFinder: SyntaxAnyVisitor {
    var earliest: AbsolutePosition?

    private func note(_ position: AbsolutePosition) {
        if earliest.map({ position < $0 }) ?? true { earliest = position }
    }

    override func visitAny(_ node: Syntax) -> SyntaxVisitorContinueKind {
        guard node.hasError else { return .skipChildren }
        if node.is(UnexpectedNodesSyntax.self) {
            note(node.positionAfterSkippingLeadingTrivia)
        }
        if let token = node.as(TokenSyntax.self) {
            if token.presence == .missing { note(token.positionAfterSkippingLeadingTrivia) }
            if let diagnostic = token.tokenDiagnostic, diagnostic.severity == .error {
                note(token.position.advanced(by: Int(diagnostic.byteOffset)))
            }
        }
        return .visitChildren
    }
}

// MARK: - UIKit views

private func isUIKitViewFile(_ tree: SourceFileSyntax) -> Bool {
    let importsUIKit = tree.statements.contains { item in
        item.item.as(ImportDeclSyntax.self)?.path.first?.name.text == "UIKit"
    }
    guard importsUIKit else { return false }
    let finder = UIKitSubclassFinder(viewMode: .sourceAccurate)
    finder.walk(tree)
    return finder.found
}

/// UIKit's own view and view-controller classes.
private let uiKitViewClasses: Set<String> = [
    "UIView", "UIControl", "UIButton", "UILabel", "UIImageView", "UIScrollView", "UITableView", "UICollectionView",
    "UIStackView", "UITextField", "UITextView", "UITableViewCell", "UICollectionViewCell", "UICollectionReusableView",
    "UIViewController", "UITableViewController", "UICollectionViewController", "UINavigationController",
    "UITabBarController", "UIPageViewController",
]

/// A superclass (a class's first inherited type) that makes it a UIKit view, by name: one of UIKit's view and
/// view-controller classes, or a name ending in `View`, `ViewController`, `Cell` or `Control` (a project's own base view).
func isUIKitViewType(_ name: String) -> Bool {
    let last = name.split(separator: ".").last.map(String.init) ?? name
    return uiKitViewClasses.contains(last) || ["View", "ViewController", "Cell", "Control"].contains { last.hasSuffix($0) }
}

private final class UIKitSubclassFinder: SyntaxVisitor {
    var found = false

    override func visit(_ node: ClassDeclSyntax) -> SyntaxVisitorContinueKind {
        if let first = node.inheritanceClause?.inheritedTypes.first, isUIKitViewType(first.type.trimmedDescription) {
            found = true
        }
        return found ? .skipChildren : .visitChildren
    }
}

// MARK: - numbers

/// How a number argument reads.
enum NumberRead: Equatable {
    /// A non-negative decimal literal (or a division of two, when allowed): its value and its canonical text.
    case value(Double, String)
    /// A number literal that can't be read exactly, and why.
    case skip(String)
    /// No number literal at all (a token, a variable, `.infinity`): not a value.
    case notALiteral
}

private func unwrapParens(_ expr: ExprSyntax) -> ExprSyntax {
    var current = expr
    while let tuple = current.as(TupleExprSyntax.self), tuple.elements.count == 1, let only = tuple.elements.first, only.label == nil {
        current = only.expression
    }
    return current
}

private func containsNumberLiteral(_ node: some SyntaxProtocol) -> Bool {
    node.tokens(viewMode: .sourceAccurate).contains { token in
        switch token.tokenKind {
        case .integerLiteral, .floatLiteral: true
        default: false
        }
    }
}

/// `13`, `13.50`, `1_000` → `13`, `13.5`, `1000`; nil for hex, octal, binary and exponent forms.
func canonicalDecimal(_ literal: String) -> String? {
    let text = literal.replacingOccurrences(of: "_", with: "")
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count <= 2, let whole = parts.first, !whole.isEmpty, whole.allSatisfy({ $0 >= "0" && $0 <= "9" }) else { return nil }
    var integer = String(whole.drop { $0 == "0" })
    if integer.isEmpty { integer = "0" }
    guard parts.count == 2 else { return integer }
    let fraction = parts[1]
    guard !fraction.isEmpty, fraction.allSatisfy({ $0 >= "0" && $0 <= "9" }) else { return nil }
    let trimmed = String(fraction.reversed().drop { $0 == "0" }.reversed())
    return trimmed.isEmpty ? integer : "\(integer).\(trimmed)"
}

private func readLiteral(_ expr: ExprSyntax) -> NumberRead {
    let expr = unwrapParens(expr)
    let token: TokenSyntax
    if let int = expr.as(IntegerLiteralExprSyntax.self) {
        token = int.literal
    } else if let float = expr.as(FloatLiteralExprSyntax.self) {
        token = float.literal
    } else if let prefix = expr.as(PrefixOperatorExprSyntax.self), containsNumberLiteral(prefix.expression) {
        return prefix.operator.text == "-" ? .skip("a negative number") : .skip("an expression, not a single number literal")
    } else {
        return containsNumberLiteral(expr) ? .skip("an expression, not a single number literal") : .notALiteral
    }
    guard let text = canonicalDecimal(token.text), let value = Double(text) else {
        return .skip("\(token.text) is not a decimal literal")
    }
    return .value(value, text)
}

/// A number literal, or, with `division`, `a / b` of two of them (`120/255`): Swift types both operands as the
/// argument's floating-point type, so the value is the real quotient. With `float`, the argument's type is `Float`
/// (`#colorLiteral`'s initialiser), so each literal is parsed from its decimal text straight to `Float` (never through
/// `Double`, which can land on a midpoint between two Floats and round the other way: review codex-2, M02) and the
/// quotient is computed in `Float`, as Swift does.
func readNumber(_ expr: ExprSyntax, division: Bool, float: Bool = false) -> NumberRead {
    let expr = unwrapParens(expr)
    if division, let sequence = expr.as(SequenceExprSyntax.self), sequence.elements.count == 3 {
        let parts = Array(sequence.elements)
        if parts[1].as(BinaryOperatorExprSyntax.self)?.operator.text == "/" {
            let left = readLiteral(parts[0]), right = readLiteral(parts[2])
            switch (left, right) {
            case (.value(let a, _), .value(let b, _)):
                guard b != 0 else { return .skip("a division by zero") }
                let q = float ? Double(floatOf(left)! / floatOf(right)!) : a / b
                return .value(q, "\(q)")
            case (.skip(let reason), _), (_, .skip(let reason)):
                return .skip(reason)
            default:
                return .skip("an expression, not a single number literal")
            }
        }
    }
    let read = readLiteral(expr)
    if float, let f = floatOf(read) {
        let rounded = Double(f)
        return .value(rounded, "\(rounded)")
    }
    return read
}

/// A literal's value parsed from its canonical decimal text as `Float`.
private func floatOf(_ read: NumberRead) -> Float? {
    guard case .value(_, let text) = read else { return nil }
    return Float(text)
}

// MARK: - the literal scanner

private let stackCalls: Set<String> = ["VStack", "HStack", "LazyVStack", "LazyHStack", "LazyVGrid", "LazyHGrid", "GridItem"]
private let frameLabels: Set<String> = ["width", "height", "minWidth", "idealWidth", "maxWidth", "minHeight", "idealHeight", "maxHeight"]
private let uiFontSizeCalls: Set<String> = ["systemFont", "boldSystemFont", "italicSystemFont", "monospacedSystemFont", "monospacedDigitSystemFont"]
private let colorLabels: Set<String> = ["red", "green", "blue", "displayP3Red"]
/// The qualifiers of SwiftUI's `Color.RGBColorSpace` cases (`""` is the implicit member `.sRGB`).
private let colorSpaceQualifiers: Set<String> = ["", "Color.RGBColorSpace", "RGBColorSpace", "SwiftUI.Color.RGBColorSpace", "SwiftUI.RGBColorSpace"]

/// A name, or a name qualified by a framework module (`SwiftUI.Color` → `Color`); nil for anything else.
private func frameworkName(_ expr: ExprSyntax) -> String? {
    if let reference = expr.as(DeclReferenceExprSyntax.self) { return reference.baseName.text }
    if let member = expr.as(MemberAccessExprSyntax.self), let module = member.base?.as(DeclReferenceExprSyntax.self),
       frameworkModules.contains(module.baseName.text) {
        return member.declName.baseName.text
    }
    return nil
}

/// The receiver of `x.f(…)` when it is a (framework-qualified) name, `""` with no receiver (`.f(…)`), nil otherwise.
/// It looks at the receiver's own node only, never its text: a long modifier chain must not be rebuilt per call.
private func receiverName(_ member: MemberAccessExprSyntax) -> String? {
    guard let base = member.base else { return "" }
    return frameworkName(base)
}

private final class LiteralScanner: SyntaxVisitor {
    let source: SourceFile
    var values: [(Int, ScanValue)] = []
    var skipped: [(Int, ScanSkip)] = []
    /// How many `#if` blocks enclose the current node.
    private var conditional = 0
    private static let trailingClosureReason = "a colour with a trailing closure isn't the framework's red, green, blue signature; not imported"
    private static let conditionalReason = "inside a conditional compilation block (#if), which may not be compiled; not imported"

    init(source: SourceFile) {
        self.source = source
        super.init(viewMode: .sourceAccurate)
    }

    private func skip(_ node: some SyntaxProtocol, _ reason: String) {
        skipped.append((node.positionAfterSkippingLeadingTrivia.utf8Offset,
                        ScanSkip(line: source.line(of: node), reason: reason, snippet: node.trimmedDescription)))
    }

    override func visit(_ node: IfConfigDeclSyntax) -> SyntaxVisitorContinueKind {
        conditional += 1
        return .visitChildren
    }

    override func visitPost(_ node: IfConfigDeclSyntax) {
        conditional -= 1
    }

    private func dimension(_ expr: ExprSyntax, _ context: String) {
        switch readNumber(expr, division: false) {
        case .value where conditional > 0:
            skip(expr, Self.conditionalReason)
        case .value(_, let text):
            values.append((expr.positionAfterSkippingLeadingTrivia.utf8Offset,
                           ScanValue(type: "dimension", context: context, line: source.line(of: expr), value: "\(text)px")))
        case .skip(let reason):
            skip(expr, "\(reason); not imported")
        case .notALiteral:
            break
        }
    }

    private func labeled(_ arguments: LabeledExprListSyntax, _ labels: Set<String>, _ context: String) {
        for argument in arguments {
            if let label = argument.label?.text, labels.contains(label) { dimension(argument.expression, context) }
        }
    }

    override func visit(_ node: MacroExpansionExprSyntax) -> SyntaxVisitorContinueKind {
        if node.macroName.text == "colorLiteral" {
            if node.trailingClosure != nil || !node.additionalTrailingClosures.isEmpty {
                skip(node, Self.trailingClosureReason)
                return .visitChildren
            }
            color(node, Array(node.arguments), space: "srgb", alphaLabel: "alpha", alphaDefault: nil, float: true)
        }
        return .visitChildren
    }

    override func visit(_ node: FunctionCallExprSyntax) -> SyntaxVisitorContinueKind {
        let arguments = node.arguments
        // An array, not `arguments.filter`: filtering a syntax collection builds a new tree from the call to the root,
        // as deep as a modifier chain, which made the walk quadratic in the chain's length (review codex-1, N21).
        let unlabeled = Array(arguments).filter { $0.label == nil }
        if let name = frameworkName(node.calledExpression) {
            switch name {
            case "Color", "UIColor": colorCall(node, uikit: name == "UIColor")
            case _ where stackCalls.contains(name): labeled(arguments, ["spacing"], "spacing")
            case "Grid": labeled(arguments, ["horizontalSpacing", "verticalSpacing"], "spacing")
            case "RoundedRectangle": labeled(arguments, ["cornerRadius"], "radius")
            case "UIFont": labeled(arguments, ["size"], "font size")
            default: break
            }
        } else if let member = node.calledExpression.as(MemberAccessExprSyntax.self) {
            let name = member.declName.baseName.text
            switch name {
            case "padding":
                if unlabeled.count == 2, arguments.count == 2 {
                    dimension(arguments.last!.expression, "spacing")
                } else if arguments.count == 1, let only = unlabeled.first {
                    let expr = unwrapParens(only.expression)
                    if !expr.is(MemberAccessExprSyntax.self), !expr.is(ArrayExprSyntax.self) { dimension(only.expression, "spacing") }
                }
            case "frame": labeled(arguments, frameLabels, "size")
            case "rect" where ["", "RoundedRectangle"].contains(receiverName(member)): labeled(arguments, ["cornerRadius"], "radius")
            case "cornerRadius": if let first = unlabeled.first { dimension(first.expression, "radius") }
            case "system" where ["", "Font"].contains(receiverName(member)), "custom" where ["", "Font"].contains(receiverName(member)):
                labeled(arguments, ["size"], "font size")
            case _ where uiFontSizeCalls.contains(name) && receiverName(member) == "UIFont": labeled(arguments, ["ofSize"], "font size")
            default: break
            }
        }
        return .visitChildren
    }

    /// `Color(red:green:blue:)`, `Color(_ space:, red:green:blue:opacity:)`, `UIColor(red:green:blue:alpha:)`,
    /// `UIColor(displayP3Red:green:blue:alpha:)`. Other `Color(…)` calls (`Color("Name")`, `Color(uiColor:)`) hold
    /// no components and are not values.
    private func colorCall(_ node: FunctionCallExprSyntax, uikit: Bool) {
        var arguments = Array(node.arguments)
        let labels = Set(arguments.compactMap { $0.label?.text })
        if labels.contains("white") { return skip(node, "a white (grey level) colour isn't read; not imported") }
        if labels.contains("hue") { return skip(node, "a hue, saturation and brightness colour isn't read; not imported") }
        // `Color("Name")`, `Color(uiColor:)`, `UIColor(named:)`: no components, not a value.
        guard !labels.isDisjoint(with: colorLabels) else { return }
        // A trailing closure is an argument the framework's signatures don't take: a project's own initialiser.
        if node.trailingClosure != nil || !node.additionalTrailingClosures.isEmpty { return skip(node, Self.trailingClosureReason) }
        var space = "srgb"
        if uikit {
            if labels.contains("displayP3Red") { space = "display-p3" }
        } else if let first = arguments.first, first.label == nil {
            // Only the framework's own cases: the implicit member `.sRGB` or one qualified by `Color.RGBColorSpace`.
            // `Palette.sRGB` may be any colour space.
            let member = unwrapParens(first.expression).as(MemberAccessExprSyntax.self)
            let qualifier = member.map { $0.base?.trimmedDescription.filter { !$0.isWhitespace } ?? "" }
            switch qualifier.flatMap({ colorSpaceQualifiers.contains($0) ? member?.declName.baseName.text : nil }) {
            case "sRGB": space = "srgb"
            case "displayP3": space = "display-p3"
            case "sRGBLinear": return skip(node, "a linear sRGB colour isn't read; not imported")
            default: return skip(node, "colour space \(first.expression.trimmedDescription) isn't read; not imported")
            }
            arguments.removeFirst()
        }
        let red = uikit && space == "display-p3" ? "displayP3Red" : "red"
        color(node, arguments, space: space, alphaLabel: uikit ? "alpha" : "opacity", alphaDefault: uikit ? nil : 1, redLabel: red)
    }

    private func color(_ node: some ExprSyntaxProtocol, _ arguments: [LabeledExprSyntax], space: String, alphaLabel: String,
                       alphaDefault: Double?, redLabel: String = "red", float: Bool = false) {
        let labels = arguments.map { $0.label?.text ?? "_" }
        let expected = [redLabel, "green", "blue"]
        let rest = Array(labels.dropFirst(3))
        guard Array(labels.prefix(3)) == expected, rest == [alphaLabel] || (rest.isEmpty && alphaDefault != nil) else {
            let signature = (expected + (alphaDefault == nil ? [alphaLabel] : ["\(alphaLabel) (optional)"])).map { "\($0):" }
            return skip(node, "a colour whose arguments (\(labels.map { "\($0):" }.joined(separator: " "))) aren't the red, green, blue signature \(signature.joined(separator: " ")); not imported")
        }
        var numbers: [Double] = []
        for argument in arguments {
            let label = argument.label!.text
            switch readNumber(argument.expression, division: true, float: float) {
            case .value(let v, _):
                guard v >= 0, v <= 1 else { return skip(node, "\(label) \(argument.expression.trimmedDescription) is outside 0…1 (an extended-range colour); not imported") }
                numbers.append(v)
            case .skip(let reason):
                return skip(node, "\(label): \(reason); not imported")
            case .notALiteral:
                return skip(node, "\(label) \(argument.expression.trimmedDescription) is not a number literal; not imported")
            }
        }
        // The receiver of `.opacity(…)`, looking through parentheses, casts (`as`, `as!`, `as?`) and the `?` or `!`
        // after them: `(Color(…) as Color).opacity(0.5)`, `(Color(…) as? Color)?.opacity(0.5)` (review codex-2, M03).
        var receiver = Syntax(node)
        while true {
            if let element = receiver.parent?.as(LabeledExprSyntax.self), element.label == nil,
               let list = element.parent?.as(LabeledExprListSyntax.self), list.count == 1,
               let tuple = list.parent?.as(TupleExprSyntax.self) {
                receiver = Syntax(tuple)
            } else if let list = receiver.parent?.as(ExprListSyntax.self), list.count == 3, list.first?.id == receiver.id,
                      list.dropFirst().first?.is(UnresolvedAsExprSyntax.self) == true,
                      let sequence = list.parent?.as(SequenceExprSyntax.self) {
                receiver = Syntax(sequence)
            } else if let parent = receiver.parent, parent.is(OptionalChainingExprSyntax.self) || parent.is(ForceUnwrapExprSyntax.self) {
                receiver = parent
            } else {
                break
            }
        }
        if let member = receiver.parent?.as(MemberAccessExprSyntax.self), member.base?.id == receiver.id,
           member.declName.baseName.text == "opacity" {
            return skip(node, "its .opacity(…) changes the colour; not imported")
        }
        if conditional > 0 { return skip(node, Self.conditionalReason) }
        let alpha = numbers.count == 4 ? numbers[3] : alphaDefault!
        values.append((node.positionAfterSkippingLeadingTrivia.utf8Offset,
                       ScanValue(type: "color", context: "color", line: source.line(of: node),
                                 color: ScanColor(colorSpace: space, components: Array(numbers.prefix(3)), alpha: alpha))))
    }
}
