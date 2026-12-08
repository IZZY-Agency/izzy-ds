import Testing
import IzzyDSSwiftCheckCore

/// Fix round 3 (`task-3-round3.md` rows F1–F12, R6, R6b), fixtures in `Fixtures/round3/`.
@Suite struct Round3Tests {
    private func snippets(_ response: CheckResponse, line: Int) -> [String] {
        response.findings.filter { $0.line == line }.map(\.snippet)
    }

    @Test func defaultsAssignmentsArraysContextualInitsAndShapeStyleParametersAreChecked() throws {
        let response = try checkFixtures(["round3/Values.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/registry-only", 26),   // F2: self.pad = 13
            RuleLine("ios/registry-only", 27),   // F2: self.ink = .red
            RuleLine("ios/registry-only", 28),   // F2 + F3: tones = on ? [.red] : […]
            RuleLine("ios/registry-only", 33), RuleLine("ios/registry-only", 33),
            RuleLine("ios/registry-only", 33), RuleLine("ios/registry-only", 33),   // F1 defaults, F5 default .init
            RuleLine("ios/registry-only", 38), RuleLine("ios/registry-only", 38),
            RuleLine("ios/registry-only", 38), RuleLine("ios/registry-only", 38),   // F5 binding .init, F3 elements
            RuleLine("ios/raw-declaration", 39),   // F3: let inks: [Color] = [.red, .blue]
            RuleLine("ios/registry-only", 42),   // F6: .primary into a Color parameter
            RuleLine("ios/registry-only", 43),   // F10: .red into an S: ShapeStyle property
        ])
        #expect(snippets(response, line: 33) == [".red", ".red", "12", "13"])   // `size: CGFloat = 99` never reaches a constrained position (F9)
        #expect(snippets(response, line: 38) == [".blue", ".blue", ".red", "8"])
        #expect(snippets(response, line: 42) == [".primary"])
        // Lines 44–46: `.secondary` into ShapeStyle, `Product(price: 9.99, weight: 2.5)` (F9), `.clear` and `0` pass.
    }

    @Test func colorForms() throws {
        let response = try checkFixtures(["round3/Colors.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [5, 13, 13, 14, 16, 27, 27].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            ".red",                                  // F5: let stopA: Gradient.Stop = .init(color: .red, …)
            ".blue", ".red",                         // F7: .linearGradient(.init(colors: […]), …)
            "stopA",                                 // F8: a stop element that is a name
            "Color.ds.textDefault.opacity(0.5)",     // R6
            ".blue", ".red",                         // F4: textColor = flag ? .red : .blue
        ])
        // Lines 15 (F11), 17–19 (R6) and 20 (R6b) pass.
    }

    @Test func namesResolveInTheirOwnScopeFirst() throws {
        #expect(try ruleLines(["round3/Scopes.swift"]) == [
            RuleLine("ios/raw-declaration", 6),   // Loose.spacing = 13, the only raw `spacing`
            RuleLine("ios/registry-only", 6),     // …used by Loose itself, which makes it a design value (G12)
            RuleLine("ios/registry-only", 24),    // the local `gap = 13.0` shadows the member
        ])
    }
}
