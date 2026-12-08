import Testing
import IzzyDSSwiftCheckCore

/// Fix round 5 (`task-3-round5.md` rows G1–G12), fixtures in `Fixtures/round5/`.
@Suite struct Round5Tests {
    @Test func valuesForwardedToAConstrainedPositionAreCheckedAtTheirSource() throws {
        let response = try checkFixtures(["round5/Flow.swift"])
        // G1: Outer → Inner, an init parameter stored under another name, a forwarding function, and a View
        // extension wrapping a ViewModifier. `Product(price: 9.99)` (line 41) never reaches one and passes.
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [36, 37, 38, 39].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == ["13", "14", "15", "16"])
    }

    @Test func globalsComeAfterMembersAndSameNameOptionalBindingsResolveOutward() throws {
        // G2: `Panel`'s member `gutter` (line 8) wins over the global; `Plain` (line 12) sees the global.
        // G7: `if let inset = inset` (20) and `guard let radius = radius` (25) resolve to the stored properties.
        #expect(try ruleLines(["round5/Scoping.swift"]) == [
            RuleLine("ios/raw-declaration", 4),
            RuleLine("ios/registry-only", 12),
        ])
    }

    @Test func optionalsBridgesGradientsViewChainsAndRawNumbers() throws {
        let response = try checkFixtures(["round5/Values.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/raw-declaration", 23),   // G10: `Color(white: 0)`
            RuleLine("ios/registry-only", 29),     // G4: `.opacity(Double(0.5))`
            RuleLine("ios/registry-only", 34),     // G8: `tint ?? .red`
            RuleLine("ios/registry-only", 35),     // G10: `Color(red: 0, green: 0, blue: 0)` in a closure
            RuleLine("ios/registry-only", 36),     // G11: `Swatch(tint: Color.ds.textDefault.opacity(0.5))`
        ])
        #expect(response.findings.map(\.snippet) == [
            "black = Color(white: 0)",
            "Color.ds.textDefault.opacity(Double(0.5))",
            "tint ?? .red",
            "Color(red: 0, green: 0, blue: 0)",
            "Color.ds.textDefault.opacity(0.5)",
        ])
        // Passing: G8 nil declarations and uses (18–20, 27, 32, 33), G9 `UIColor(Color.ds.actionPrimary)` (21),
        // G12 `[CGFloat] = [0, 0.4, 1]` never reaching a constrained position (22), G3 a token gradient into a
        // ShapeStyle parameter (28), G5 a view function or view name followed by modifiers (30, 31).
    }
}
