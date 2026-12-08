import Foundation
import Testing
import IzzyDSSwiftCheckCore

/// The independent review of PR #91 (findings S01–S18), fixtures in `Fixtures/codex1/`.
@Suite struct CodexReviewTests {
    private func found(_ file: String) throws -> [String] {
        let lines = try checkFixtures(["codex1/\(file)"]).findings.map { "\($0.line) \($0.rule) \($0.snippet)" }
        print("codex1 \(file): \(lines)")
        return lines
    }

    @Test func s01TernaryKeepsAMultiTokenElse() throws {
        // A multi-token `else` is judged like the same expression on its own: runtime arithmetic passes (12, 14,
        // 16, 25); an additive literal in it (18) and a literal `then` (20) stay raw.
        #expect(try found("Ternary.swift") == [
            "18 ios/registry-only compact ? DS.Space.inlineMd : proxy.size.width - 24",
            "20 ios/registry-only compact ? 24 : proxy.size.width / 2",
        ])
    }
}
