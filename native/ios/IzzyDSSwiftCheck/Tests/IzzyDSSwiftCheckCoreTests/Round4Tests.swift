import Testing
import IzzyDSSwiftCheckCore

/// Fix round 4: the R6 refinement (`Fixtures/round4/`).
@Suite struct Round4Tests {
    @Test func chainedCallsOnARegistryColourFailOnlyOnRawArguments() throws {
        let response = try checkFixtures(["round4/ChainArguments.swift"])
        // Lines 8–10 (`edges: .bottom`, `.container, edges: .all`, `Edge.Set.top`) and 13 (a token, zero) pass.
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [11, 12, 14, 15].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            "Color.ds.textDefault.opacity(0.5)",                                   // a non-zero number
            "Color.ds.textDefault.mix(with: .red, by: 0)",                         // an implicit colour member
            "Color.ds.textDefault.opacity(alpha)",                                 // a name resolving to 0.5
            "Color.ds.textDefault.mix(with: Color(red: 1, green: 0, blue: 0), by: 0)",   // a raw colour constructor
        ])
    }
}
