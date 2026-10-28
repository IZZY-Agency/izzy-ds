import Testing
import IzzyDSSwiftCheckCore

/// Round 8 (`task-3-round8.md` rows K1–K8), fixtures in `Fixtures/round8/`.
@Suite struct Round8Tests {
    private func rule(_ response: CheckResponse) -> [RuleLine] {
        response.findings.map { RuleLine($0.rule, $0.line) }
    }

    @Test func nestedTypeConstantsAndSuperclassMembersResolve() throws {
        // K1: `Constants.Motion.quick` (14) and `Self.Metrics.fade` (15) resolve to their gated literals, so the
        // declarations (6, 10) and the uses are raw. K2: `self.radius` in `PhotoCard` (24) resolves to `BaseCard.radius`.
        #expect(try ruleLines(["round8/Nested.swift"]) == [
            RuleLine("ios/raw-declaration", 6),
            RuleLine("ios/raw-declaration", 10),
            RuleLine("ios/registry-only", 14),
            RuleLine("ios/registry-only", 15),
            RuleLine("ios/raw-declaration", 20),
            RuleLine("ios/registry-only", 24),
        ])
    }

    @Test func conversionsAndCallsInNumericPositions() throws {
        let response = try checkFixtures(["round8/Conversions.swift"])
        // K3 (13, 14) and K4 (15–18) pass; a literal argument to `min` (19) and a local function returning a
        // literal (20) are raw.
        #expect(rule(response) == [19, 20].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["min(proxy.size.width, 400)", "gutterWidth()"])
    }

    @Test func entryTypesIterationEdgesAndRootMarking() throws {
        // K5: an unannotated `@Entry var themeA = ThemeA()` types `themeA`, so `ThemeA.fade` is raw (4, 19).
        // K6: no edge through `widths.indices` (20) or `0..<ratios.count` (21), and no seed from a ternary's
        // condition (22). K8: `counts.count` (23) doesn't mark `counts`.
        #expect(try ruleLines(["round8/Edges.swift"]) == [
            RuleLine("ios/raw-declaration", 4),
            RuleLine("ios/registry-only", 19),
        ])
    }

    @Test func localFunctionsAreJudgedByTheirResultsInEveryPosition() throws {
        // Addendum: `.font(titleFont(for:))` returning tokens (13) and `.tracking(trackingFor(size))` (15) pass;
        // a branch returning `.system(size: 17)` makes `rawTitleFont(for:)` raw (14).
        let response = try checkFixtures(["round8/LocalFunctions.swift"])
        #expect(rule(response) == [RuleLine("ios/registry-only", 14)])
        #expect(response.findings.map(\.snippet) == ["rawTitleFont(for: sizeClass)"])
    }

    @Test func multiplicativeCompoundAssignmentsAreRuntime() throws {
        // K7: `*= 2` and `/= 2` scale the runtime target; `+= 16` stays raw (J12).
        let response = try checkFixtures(["round8/Compound.swift"])
        #expect(rule(response) == [RuleLine("ios/registry-only", 9)])
        #expect(response.findings.map(\.snippet) == ["16"])
    }
}
