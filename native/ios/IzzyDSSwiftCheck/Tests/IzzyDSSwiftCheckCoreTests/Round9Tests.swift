import Testing
import IzzyDSSwiftCheckCore

/// Round 9 (`task-3-round9.md` rows L1–L8), fixtures in `Fixtures/round9/`.
@Suite struct Round9Tests {
    private func rule(_ response: CheckResponse) -> [RuleLine] {
        response.findings.map { RuleLine($0.rule, $0.line) }
    }

    @Test func methodsArgumentsStaticHelpersAndMemberReads() throws {
        let response = try checkFixtures(["round9/Helpers9.swift"])
        // L2: `palette.radius()` is judged by `Palette.radius` (29); `palette.gap(for:)` returns tokens (30).
        // L3: a literal argument to a method on a runtime value is raw (31, 32). L6: `.cardTitle(compact:)` and
        // `Color.status(on)` are judged by their results (33, 34). L7: `proxy.frame(in:).minY` is runtime (35, 36).
        #expect(rule(response) == [29, 31, 32].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            "palette.radius()",
            "UIFontMetrics.default.scaledValue(for: 44)",
            "proxy.size.width.truncatingRemainder(dividingBy: 400)",
        ])
    }

    @Test func methodsAndNestedTypesAreScopedToTheirOwner() throws {
        let response = try checkFixtures(["round9/Scoped9.swift"])
        // L2: each view's `spacing()` is its own (8 passes, 15 is raw). L4: each `private enum Metrics` is its
        // own type, so only `ViewA9.Metrics.fade = 0.2` is raw (5, 8).
        #expect(rule(response) == [
            RuleLine("ios/raw-declaration", 5),
            RuleLine("ios/registry-only", 8),
            RuleLine("ios/registry-only", 15),
        ])
        #expect(response.findings.map(\.snippet) == ["fade: Double = 0.2", "Metrics.fade", "spacing()"])
    }

    @Test func assignmentConditionsAndStaticMemberTypes() throws {
        // L8: `@Entry var motionTheme = MotionTheme.standard` types `motionTheme`, so `MotionTheme.fade` is raw
        // (6, 17). L5: the condition of `stack.spacing = fontScales[1] > 1.3 ? … : 0` marks nothing (22).
        #expect(try ruleLines(["round9/Seeds9.swift"]) == [
            RuleLine("ios/raw-declaration", 6),
            RuleLine("ios/registry-only", 17),
        ])
    }

    @Test func sharedHelperNamesScaleLinearly() throws {
        // L1: views that each declare `spacing()`, best of 3 runs each.
        let small = try SyntheticInputs.check(SyntheticInputs.sharedHelpers(100), runs: 3)
        let large = try SyntheticInputs.check(SyntheticInputs.sharedHelpers(400), runs: 3)
        print("izzy-ds perf: shared helpers N=100 \(small.seconds)s, N=400 \(large.seconds)s")
        #expect(large.response.findings.isEmpty)
        #expect(large.seconds <= small.seconds * 8, "N=100: \(small.seconds)s, N=400: \(large.seconds)s")
    }
}
