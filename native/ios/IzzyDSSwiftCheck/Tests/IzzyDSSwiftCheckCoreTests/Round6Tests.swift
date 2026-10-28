import Foundation
import Testing
import IzzyDSSwiftCheckCore

/// Round 6 (`task-3-round6.md` rows H1–H11), fixtures in `Fixtures/round6/`.
@Suite struct Round6Tests {
    private func rule(_ response: CheckResponse) -> [RuleLine] {
        response.findings.map { RuleLine($0.rule, $0.line) }
    }

    @Test func scalarCGFloatIsAlwaysJudgedAndTheNewSeedsMark() throws {
        let response = try checkFixtures(["round6/Backstop.swift"])
        #expect(rule(response) == [
            RuleLine("ios/raw-declaration", 5),    // H1a: `cardCorner: CGFloat = 12`, used only in UIKit
            RuleLine("ios/raw-declaration", 7),    // H1b: an EnvironmentKey's defaultValue, via @Environment(\.fade)
            RuleLine("ios/raw-declaration", 10),   // H1b: @Entry, via @Environment(\.slide)
            RuleLine("ios/raw-declaration", 20),   // H1a: `@State var level: CGFloat = 7`, used only through `$level`
            RuleLine("ios/raw-declaration", 21),   // H1b: `$duration` into a @Binding used in an animation
            RuleLine("ios/registry-only", 30),     // safeAreaPadding
            RuleLine("ios/registry-only", 31),     // contentMargins
            RuleLine("ios/registry-only", 32),     // listRowSpacing
            RuleLine("ios/registry-only", 33),     // presentationCornerRadius
            RuleLine("ios/registry-only", 34),     // UnevenRoundedRectangle radius
            RuleLine("ios/registry-only", 44),     // layer.cornerRadius = cardCorner
            RuleLine("ios/registry-only", 45),     // layer.borderWidth = 2
            RuleLine("ios/registry-only", 46),     // stack.spacing = 8
            RuleLine("ios/registry-only", 48),     // directionalLayoutMargins = NSDirectionalEdgeInsets(top: 4, …)
        ])
        // Line 11's `self[FadeKey.self]` getter is a runtime value; 35, 47 (`.zero`) and 49 (`0`) pass.
    }

    @Test func arithmeticWithARuntimeOperandIsRuntime() throws {
        let response = try checkFixtures(["round6/Arithmetic.swift"])
        // Lines 18–20 pass: `proxy.size.width / 3` forwarded twice, `proxy.size.width * 0.1`, `-DS.Space.inlineMd`.
        #expect(rule(response) == [21, 22, 23].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["DS.Space.inlineMd * 2", "8 * 2", "DS.Space.inlineMd * 2"])
    }

    @Test func chainsRootedInRuntimeValuesAreRuntimeAndMembersOnlyOtherwise() throws {
        // H3: `proxy.size.width` marks and judges no `width`; `model.gap` sees members only, not the local `gap`.
        #expect(try ruleLines(["round6/RuntimeChains.swift"]) == [])
    }

    @Test func aGlobalInsideAFileLevelIfConfigIsAGlobal() throws {
        // H5: `Plain6` resolves `gutter6` to the `#if DEBUG` global; only `Other6`'s raw member is flagged.
        #expect(try ruleLines(["round6/IfConfig.swift"]) == [RuleLine("ios/raw-declaration", 8)])
    }

    @Test func optionalChainsClearRootsAndRawChainsThroughNames() throws {
        // H8 (20–22) and H9 (23, 24) pass; H10: `let faded = Color.ds.textDefault.opacity(0.5)` is raw (17).
        #expect(try ruleLines(["round6/Chains.swift"]) == [RuleLine("ios/raw-declaration", 17)])
    }

    @Test func selfInitTupleConstantsAndConstantBindings() throws {
        let response = try checkFixtures(["round6/Initializers.swift"])
        #expect(rule(response) == [
            RuleLine("ios/registry-only", 7),      // self.init(compact ? 7 : 9)
            RuleLine("ios/raw-declaration", 17),   // (gap: CGFloat, radius: CGFloat) = (13, 8)
            RuleLine("ios/registry-only", 21),     // Knob(radius: .constant(12))
        ])
        #expect(response.findings.map(\.snippet) == ["compact ? 7 : 9", "metrics: (gap: CGFloat, radius: CGFloat) = (13, 8)", ".constant(12)"])
    }

    @Test func rectangleCornerRadiiAreRadii() throws {
        // Addendum: `RectangleCornerRadii(topLeading:bottomLeading:bottomTrailing:topTrailing:)` (its one public
        // initializer in the iOS 27 SDK), also as `.init(…)` typed by an annotation (5) or by `cornerRadii:` (9).
        let response = try checkFixtures(["round6/CornerRadii.swift"])
        #expect(rule(response) == [5, 8, 9].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["12", "8", "6"])
        // Line 8's `bottomLeading: 0` and tokens, line 10 (tokens) and line 11 (a name) pass.
    }

    @Test func cornerInsetsAndCornerStylesAreRadii() throws {
        // Addendum 2: `RectangleCornerInsets` CGSize components (5, and `.init` typed by `inset(by:)` on 9);
        // `RoundedRectangularShapeCorners` and `ConcentricRectangle` corner literals (6, 7, 12, 14) and
        // `.concentric(minimum:)` (8). `.concentric`, `.fixed(token)`, zero and `.zero` pass (6, 13, 14).
        let response = try checkFixtures(["round6/Corners.swift"])
        #expect(rule(response) == [5, 5, 6, 7, 8, 9, 12, 14].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["6", "6", "12", "10", "4", "3", "8", "5"])
    }

    /// H4: a reverse-order forwarding chain through explicit initializers (`V0` passes its gap to
    /// `V1(spacing:)`, which stores it as `gap` … the last pads with it).
    private func timeChain(_ count: Int) throws -> (seconds: Double, findings: [Finding]) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-chain-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        var source = "// test input: a generated forwarding chain (row H4)\nimport SwiftUI\n"
        for index in 0..<count {
            let body = index == count - 1 ? "Text(\"x\").padding(gap)" : "V\(index + 1)(spacing: gap)"
            source += "struct V\(index): View { let gap: CGFloat; init(spacing: CGFloat) { self.gap = spacing }; var body: some View { \(body) } }\n"
        }
        source += "struct Root: View { var body: some View { V0(spacing: 13) } }\n"
        try source.write(to: dir.appendingPathComponent("Chain.swift"), atomically: true, encoding: .utf8)
        let request = CheckRequest(version: 1, root: dir.path, files: ["Chain.swift"], contextFiles: ["Chain.swift"],
                                   registry: Fixtures.registry, rules: Fixtures.rules)
        var best = Double.infinity
        var findings: [Finding] = []
        for _ in 0..<3 {
            let start = ContinuousClock.now
            findings = try runCheck(request).findings
            let elapsed = ContinuousClock.now - start
            best = min(best, Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18)
        }
        return (best, findings)
    }

    @Test func markingScalesLinearlyWithAForwardingChain() throws {
        let small = try timeChain(100)
        let large = try timeChain(400)
        // The literal reaches `.padding` through the whole chain, so it is flagged at `V0(spacing: 13)`.
        #expect(large.findings.map(\.snippet) == ["13"])
        #expect(large.seconds <= small.seconds * 8, "N=100: \(small.seconds)s, N=400: \(large.seconds)s")
    }
}
