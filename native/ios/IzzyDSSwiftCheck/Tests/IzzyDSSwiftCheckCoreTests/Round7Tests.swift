import Foundation
import Testing
import IzzyDSSwiftCheckCore

/// Round 7 (`task-3-round7.md` rows J1–J13), fixtures in `Fixtures/round7/`.
@Suite struct Round7Tests {
    private func rule(_ response: CheckResponse) -> [RuleLine] {
        response.findings.map { RuleLine($0.rule, $0.line) }
    }

    @Test func uikitGeometryThroughSDKAndExternalMembersIsRuntime() throws {
        // J1: `imageView.frame.height / 2` (an external type's members), `self.frame.height / 2` (a member the
        // context type doesn't declare) and `view.bounds.width / 2` (a root that isn't local, member or global)
        // are runtime, although `Metrics7` declares `height` and `width` and `Holder7` declares `view`.
        #expect(try ruleLines(["round7/Geometry.swift"]) == [])
    }

    @Test func environmentPropertiesAreTypedByTheirKey() throws {
        // J2: `app.fade` resolves in `AppTheme` and `theme.slide` in `ThemeValues`, so both gated `Double`
        // literals reach `.easeIn`/`.easeOut` durations: raw declarations (4, 5), and raw at their uses (17, 18).
        #expect(try ruleLines(["round7/Environment.swift"]) == [
            RuleLine("ios/raw-declaration", 4),
            RuleLine("ios/raw-declaration", 5),
            RuleLine("ios/registry-only", 17),
            RuleLine("ios/registry-only", 18),
        ])
    }

    @Test func closuresConstrainedChainArgumentsNilCoalescingAndEnumLikeBranches() throws {
        let response = try checkFixtures(["round7/Chains7.swift"])
        // J3: `onTapGesture { }` (5) and `Color.clear.onAppear { }` (12) pass; `frame(height: 1)` is reported
        // once, by the frame rule (6). J6: `override ?? proxy.size.width / 10` passes (13). J8: an enum-like
        // branch passes (14), a literal branch doesn't (15).
        #expect(rule(response) == [RuleLine("ios/registry-only", 6), RuleLine("ios/registry-only", 15)])
        #expect(response.findings.map(\.snippet) == ["1", "12"])
    }

    @Test func functionResultsAreRuntimeOnlyWhenTheirInputsAre() throws {
        let response = try checkFixtures(["round7/Calls7.swift"])
        // J5: a local function judged by its body (10), `max` with a raw literal (11), a method on a raw base
        // (12) and an array literal's subscript (13) are raw; 14 and 15 are geometry and pass.
        #expect(rule(response) == [10, 11, 12, 13].map { RuleLine("ios/registry-only", $0) })
    }

    @Test func assignmentsLayoutConstantsAndAdditiveLiterals() throws {
        let response = try checkFixtures(["round7/Assignments7.swift"])
        #expect(rule(response) == [10, 20, 21, 22, 24, 28, 29].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            "8",                     // J7: reported once, by F2
            "12",                    // J10: setCustomSpacing(_:after:)
            "16",                    // J10: compound assignment `constant += 16`
            "20",                    // J10: member write `contentInset.bottom = 20`
            "layer.cornerRadius = insets.bottom + 24",   // J12: an additive literal is a design offset
            "16",                    // J10: constraint(equalTo:constant:)
            "44",                    // J10: constraint(equalToConstant:)
        ])
        // 23 (`layoutMargins.left = token`), 25 (`bounds.height / 2`), 26 (runtime + token), 30 (`multiplier:`,
        // `constant: 0`) and 31 (`greaterThanOrEqualToConstant: token`) pass.
    }

    @Test func iteratedCollectionsAreMarkedThroughTheirClosureParameters() throws {
        // J11: `gap` in `ForEach(gaps…)` and `radius` in `radii.map` reach constrained positions; `labels` doesn't.
        #expect(try ruleLines(["round7/Collections7.swift"]) == [
            RuleLine("ios/raw-declaration", 5),
            RuleLine("ios/raw-declaration", 6),
        ])
    }

    @Test func cornerSizesAreRadii() throws {
        let response = try checkFixtures(["round7/CornerSize7.swift"])
        // J13: `RoundedRectangle(cornerSize:)` and `.rect(cornerSize:)` components; `.zero` and zero pass.
        #expect(rule(response) == [7, 8].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["8", "6"])
    }

    @Test func aDoublingChainIsCheckedInLinearTime() throws {
        // J4: 24 levels, each referring to the previous one twice, in under a second (debug build).
        let run = try SyntheticInputs.check(SyntheticInputs.doublingChain(24))
        #expect(run.seconds < 1, "n=24 took \(run.seconds)s")
        #expect(run.response.findings.count == 24)   // every `gK = gK-1 + gK-1` combines tokens into a new value
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["IZZY_DS_PERF"] == "1"))
    func syntheticAppBenchmark() throws {
        // J9: the 2000-view app (50 files). Compare the printed time with a 777592e build for the 1.5× budget.
        let run = try SyntheticInputs.check(SyntheticInputs.app(views: 2000, files: 50))
        print("izzy-ds perf: 2000-view app checked in \(run.seconds)s")
        #expect(run.response.findings.isEmpty)
    }
}
