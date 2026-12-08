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

    @Test func s02TheNearestScopeShadowsAnOuterLocal() throws {
        // The inner token (13), the closure parameter (22) and the `if let` binding (25) shadow the raw outer
        // locals; the `else` branch (27) and the use after (29) still read the raw outer `inset`.
        #expect(try found("Shadow.swift") == [
            "10 ios/raw-declaration gap: CGFloat = 13",
            "19 ios/raw-declaration inset: CGFloat = 11",
            "27 ios/registry-only inset",
            "29 ios/registry-only inset",
        ])
    }

    @Test func s03TokenOnlyChainsAreColoursInEveryColourPosition() throws {
        // R6 in a `Color` declaration and in `shadow(color:)`: token-only chains pass (5, 7, 8, 13, 15, 17);
        // a raw opacity stays reported where written (6, 19) and where used (21).
        #expect(try found("ColorChains.swift") == [
            "6 ios/raw-declaration faded: Color = Color.ds.textDefault.opacity(0.5)",
            "19 ios/registry-only Color.ds.textDefault.opacity(0.5)",
            "21 ios/registry-only faded",
        ])
    }

    @Test func s04PositionalOffsetsAreJudgedByTheirComponents() throws {
        // `CGSize` / `CGPoint` / `.init` built from tokens, zero and runtime values pass (12–17), written in
        // place, in a branch or held by a name. A raw component is reported (18–20), or the value around it.
        #expect(try found("Offsets.swift") == [
            "18 ios/registry-only 13",
            "19 ios/registry-only 7",
            "20 ios/registry-only 5",
            "21 ios/registry-only rawShift",
            "22 ios/registry-only open ? CGSize(width: 9, height: 0) : .zero",
        ])
    }

    @Test func s05ListItemTintFixedIsAColourPosition() throws {
        // `ListItemTint.fixed` takes a colour: `.clear` and tokens pass (6, 8, 12–14), `.red` and `.blue` don't
        // (15, 16). `GridItem.Size.fixed` and `.adaptive` stay sizes (17–19).
        #expect(try found("Fixed.swift") == [
            "15 ios/registry-only .red",
            "16 ios/registry-only .blue",
            "17 ios/registry-only 80",
            "18 ios/registry-only 81",
            "19 ios/registry-only 82",
        ])
    }

    @Test func s07AccessibilityBranchesAreHandedToTheTextRule() throws {
        // Branches that are `Text` calls are the Text rule's: localised ones pass (11, 12); `verbatim:` and a
        // plain `String` are reported once, at their own call (13, 14). A `String` branch stays reported (15).
        #expect(try found("Labels.swift") == [
            "13 ios/text-verbatim Text(verbatim: name)",
            "14 ios/text-unlocalized Text(name)",
            "15 ios/a11y-unlocalized muted ? name : \"Mute\"",
        ])
    }

    @Test func s08AnImplicitInitInAStyleArgumentIsAStrokeStyle() throws {
        // `stroke(style:)` and `strokeBorder(style:)` take a `StrokeStyle`: a literal width is raw (7–10).
        #expect(try found("Strokes.swift") == [
            "7 ios/registry-only 3",
            "8 ios/registry-only 4",
            "9 ios/registry-only 5",
            "10 ios/registry-only 6",
        ])
    }

    @Test func s13CyclesThroughArithmeticEndNormally() throws {
        // A getter or helper that reaches itself through arithmetic overflowed the stack, so the built CLI runs
        // it: a crash must not take the test runner down.
        let files = ["codex1/Cycles.swift"]
        let run = try CLIRun(["check", "--request", "-"], stdin: JSONEncoder().encode(CheckRequest(
            version: 1, root: Fixtures.dir, files: files, contextFiles: files,
            registry: Fixtures.registry, rules: Fixtures.rules
        )))
        try #require(run.status == 0, "exit \(run.status): \(run.stderr)")
        let lines = try JSONDecoder().decode(CheckResponse.self, from: run.stdout).findings.map { "\($0.line) \($0.rule) \($0.snippet)" }
        print("codex1 Cycles.swift: \(lines)")
        // Each cycle ends as a rejected value. The recursive helper and `step` add a token per level, which is
        // token arithmetic, a value outside the set (J12).
        #expect(lines == [
            "5 ios/raw-declaration gap: CGFloat { gap * 2 }",
            "9 ios/raw-declaration wide: CGFloat { narrow * 2 }",
            "10 ios/raw-declaration narrow: CGFloat { wide / 2 }",
            "11 ios/raw-declaration clamped: CGFloat { max(clamped * 2, DS.Space.inlineMd) }",
            "12 ios/raw-declaration rounded: CGFloat { (rounded + DS.Space.inlineMd).rounded() }",
            "19 ios/raw-declaration step: CGFloat { depth == 0 ? 0 : step + DS.Space.inlineMd }",
            "22 ios/registry-only inset(depth)",
            "22 ios/registry-only step",
        ])
    }

    @Test func s18ARangeOfLiteralsStaysARawArgument() throws {
        // The range case the round-9 fixture covered through a method that doesn't exist.
        #expect(try found("Ranges.swift") == ["5 ios/registry-only CGFloat.random(in: 280...400)"])
    }

    @Test func strokeBorderIsCheckedLikeStroke() throws {
        // A raw width is reported on every call that takes one (8–11, 16–18, 21, 25, 27); a token and 0 pass
        // (12–14, 22). The colour argument of `strokeBorder` is a colour position, as in `stroke` (15).
        #expect(try found("StrokeBorder.swift") == [
            "8 ios/registry-only 3",
            "9 ios/registry-only 4",
            "10 ios/registry-only 5",
            "11 ios/registry-only 6",
            "15 ios/registry-only .red",
            "16 ios/registry-only 7",
            "17 ios/registry-only 8",
            "18 ios/registry-only 9",
            "21 ios/registry-only 10",
            "25 ios/registry-only 11",
            "27 ios/registry-only 12",
        ])
    }
}
