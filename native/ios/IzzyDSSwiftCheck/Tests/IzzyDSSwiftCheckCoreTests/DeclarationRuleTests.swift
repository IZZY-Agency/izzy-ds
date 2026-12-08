import Testing
import IzzyDSSwiftCheckCore

@Suite struct DeclarationRuleTests {
    @Test func rawConstructorsAndAnnotatedRawValuesFail() throws {
        let response = try checkFixtures(["RawConstructors.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/raw-declaration", 6),
            RuleLine("ios/raw-declaration", 7),
            RuleLine("ios/raw-declaration", 9),
            RuleLine("ios/raw-declaration", 10),
            RuleLine("ios/raw-declaration", 11),
            RuleLine("ios/raw-declaration", 14),
            RuleLine("ios/raw-declaration", 16),
            RuleLine("ios/registry-only", 17),
            RuleLine("ios/registry-only", 17),
        ])
        // A binding in a multi-binding declaration is its own snippet, without the separating comma.
        // (Round 5, G12: the CGFloat declarations are raw because line 17 uses them in `.padding`.)
        #expect(response.findings.first { $0.line == 16 }?.snippet == "w: CGFloat = 2")
        let first = try #require(response.findings.first)
        #expect(first.snippet == "brand = Color(red: 1, green: 0.5, blue: 0)")
        #expect(first.symbol == "RawConstructors")
        #expect(first.message == "\"brand = Color(red: 1, green: 0.5, blue: 0)\" declares a raw constrained value; initialise it from a Color.ds / Font.ds / DS symbol (spec §5.2)")
    }
}
