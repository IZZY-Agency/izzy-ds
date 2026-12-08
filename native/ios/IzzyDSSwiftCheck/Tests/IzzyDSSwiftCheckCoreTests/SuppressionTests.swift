import Testing
import IzzyDSSwiftCheckCore

@Suite struct SuppressionTests {
    @Test func izzyDSCommentAboveGivesTheReasonAndTheSuppressedLineIsStillReported() throws {
        let response = try checkFixtures(["SuppressionReason.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/inline-suppression", 7),
            RuleLine("ios/registry-only", 8),
        ])
        #expect(response.findings[0].suppression == Suppression(
            marker: "swiftlint:disable:next izzy_ds_raw_padding",
            reason: "test input: legacy screen"
        ))
        #expect(response.findings[0].snippet == "// swiftlint:disable:next izzy_ds_raw_padding")
        #expect(response.findings[1].suppression == nil)
    }

    @Test func swiftLintCommentTailIsNotAReason() throws {
        let response = try checkFixtures(["SuppressionNoReason.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/inline-suppression", 6),
            RuleLine("ios/registry-only", 7),
        ])
        #expect(response.findings[0].suppression == Suppression(
            marker: "swiftlint:disable:next izzy_ds_raw_padding",
            reason: nil
        ))
    }

    @Test func sameLineReasonBelongsOnlyToItsOwnDisableComment() throws {
        let response = try checkFixtures(["SuppressionReasonOwnLine.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/inline-suppression", 7),
            RuleLine("ios/registry-only", 7),
            RuleLine("ios/inline-suppression", 8),
            RuleLine("ios/registry-only", 8),
        ])
        let marker = "swiftlint:disable:this izzy_ds_raw_padding"
        #expect(response.findings.compactMap(\.suppression) == [
            Suppression(marker: marker, reason: "test input: first row"),
            Suppression(marker: marker, reason: nil),
        ])
    }
}
