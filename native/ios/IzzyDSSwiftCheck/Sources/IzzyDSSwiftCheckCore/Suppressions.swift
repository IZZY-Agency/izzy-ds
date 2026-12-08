import Foundation
import SwiftSyntax

/// `ios/inline-suppression`: every comment containing `swiftlint:disable` (spec §7.5). SwiftLint has no
/// reason syntax, so the reason is a `// izzy-ds: <reason>` comment on the same line or the line above.
/// The checker's own rules don't honour these comments.
func suppressionFindings(_ source: SourceFile) -> [Finding] {
    let comments = sourceComments(source)
    var reasons: [Int: String] = [:]
    for comment in comments {
        if reasons[comment.line] == nil, let reason = izzyDSReason(comment.text) { reasons[comment.line] = reason }
    }
    let disables = comments.filter { $0.text.contains("swiftlint:disable") }
    let disableLines = Set(disables.map(\.line))
    return disables.map { comment in
        // A reason on the line above counts unless that line has a disable comment of its own, which owns it.
        let reason = reasons[comment.line] ?? (disableLines.contains(comment.line - 1) ? nil : reasons[comment.line - 1])
        let suppression = Suppression(marker: disableMarker(comment.text), reason: reason)
        return source.finding("ios/inline-suppression", at: comment.token, snippet: comment.text, line: comment.line, suppression: suppression) { _ in
            "\"\(suppression.marker)\" suppresses SwiftLint inline; izzy-ds reports it, with its reason from a // izzy-ds: comment on its line or the line above (spec §7.5)"
        }
    }
}

private struct Comment {
    let text: String
    let line: Int
    /// The token whose trivia holds the comment, for the enclosing symbol.
    let token: TokenSyntax
}

private func sourceComments(_ source: SourceFile) -> [Comment] {
    var comments: [Comment] = []
    for token in source.tree.tokens(viewMode: .sourceAccurate) {
        func collect(_ trivia: Trivia, from start: AbsolutePosition) {
            var position = start
            for piece in trivia {
                switch piece {
                case .lineComment(let text), .blockComment(let text), .docLineComment(let text), .docBlockComment(let text):
                    comments.append(Comment(text: text.trimmingCharacters(in: .whitespacesAndNewlines), line: source.line(at: position), token: token))
                default:
                    break
                }
                position = position + piece.sourceLength
            }
        }
        collect(token.leadingTrivia, from: token.position)
        collect(token.trailingTrivia, from: token.endPositionBeforeTrailingTrivia)
    }
    return comments
}

/// The disable command, from `swiftlint:disable` to the end of the command. SwiftLint 0.65.1's
/// `Command.swift` ends the rule list at its `" - "` comment delimiter; a following `//` comment or the
/// end of a block comment ends it too.
private func disableMarker(_ text: String) -> String {
    guard let start = text.range(of: "swiftlint:disable") else { return text }
    var command = text[start.lowerBound...]
    for terminator in [" - ", "//", "*/", "\n"] {
        if let end = command.range(of: terminator) { command = command[..<end.lowerBound] }
    }
    return command.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// The trimmed text after `// izzy-ds:` in a comment, if it has a non-empty one.
private func izzyDSReason(_ text: String) -> String? {
    var rest = text[...]
    while let slashes = rest.range(of: "//") {
        let after = rest[slashes.upperBound...].drop { $0 == " " || $0 == "\t" }
        if after.hasPrefix("izzy-ds:") {
            var reason = String(after.dropFirst("izzy-ds:".count))
            if text.hasPrefix("/*"), reason.hasSuffix("*/") { reason.removeLast(2) }
            reason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            return reason.isEmpty ? nil : reason
        }
        rest = rest[slashes.upperBound...]
    }
    return nil
}
