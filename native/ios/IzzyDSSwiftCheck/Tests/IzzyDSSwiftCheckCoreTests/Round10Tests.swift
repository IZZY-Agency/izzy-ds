import Testing
import IzzyDSSwiftCheckCore

/// Round 10 (`task-3-round10.md` rows M1–M9), fixtures in `Fixtures/round10/`.
@Suite struct Round10Tests {
    @Test func externalBasesTextStylesAndSuperCalls() throws {
        let response = try checkFixtures(["round10/Runtime10.swift"])
        // M1: methods on `UILabel()`, `UIFontMetrics(…)` and `UITableView()` values are runtime (16, 17, 18, 20); a
        // literal argument stays raw (19). M2: `.body` isn't a raw argument (21). M7: `super.f()` is judged by
        // the superclass's `f` (22 passes, 23 is raw).
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [19, 23].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["metrics.scaledValue(for: 12)", "super.rawInset()"])
    }

    @Test func nestedInitializersSelfAndBareCalls() throws {
        let response = try checkFixtures(["round10/Typed10.swift"])
        // M3: `Theme10.Palette()` types `palette` (31). M8: `Self()` types `standard`, so `motion.fade` is raw
        // (12, 33). M4: a bare `gap10()` resolves like `self.gap10()`, to `extension View` (34 passes); `Other10`
        // calls its own (22).
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/raw-declaration", 12),
            RuleLine("ios/registry-only", 22),
            RuleLine("ios/registry-only", 31),
            RuleLine("ios/registry-only", 33),
        ])
        #expect(response.findings.map(\.snippet) == ["fade: Double = 0.3", "gap10()", "palette.rawRadius()", "motion.fade"])
    }

    @Test func contextMethodsAndAcceptedColourRoots() throws {
        let response = try checkFixtures(["round10/Colors10.swift"])
        // M5: `palette.tint(expanded)` is `Palette10.tint`, not the modifier (20). M6: an accepted colour root
        // takes R6's chain verdict (21, 22, 23 pass; 24 is raw).
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [RuleLine("ios/registry-only", 24)])
        #expect(response.findings.map(\.snippet) == ["accent.opacity(0.5)"])
    }

    @Test func nestedHelperFanOutIsLinear() throws {
        // M9: `h24()` reaches `h0()` through 2^24 call paths unless every helper's verdict is memoised.
        let run = try SyntheticInputs.check(SyntheticInputs.helperFanOut(24))
        print("izzy-ds perf: helper fan-out n=24 checked in \(run.seconds)s")
        #expect(run.response.findings.isEmpty)
        #expect(run.seconds < 1, "n=24 took \(run.seconds)s")
    }
}
