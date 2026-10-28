import Testing
import IzzyDSSwiftCheckCore

/// The review's probe inputs (`Fixtures/review/`) and the rulings that came with them.
@Suite struct ReviewProbeTests {
    // Line 27 (`Self.gap`) resolves to a token. Line 28 (`Color.ds.textDefault.opacity(0.5)`) is a registry
    // colour followed by a call with a non-accepted argument (ruling R6).
    private let flaggedLines = [8, 9, 10, 11, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28, 29, 30, 31, 32, 33, 35, 36]

    @Test func indirectionThroughAnotherContextFileIsFlaggedAtUseAndDeclaration() throws {
        let files = ["review/CrossFileDefs.swift", "review/FalseNegatives.swift"]
        let response = try checkFixtures(files)
        let defs = response.findings.filter { $0.file == files[0] }
        // Line 21 uses `doubled` in `.padding`, which makes it a design value (round 5, G12).
        #expect(defs.map { RuleLine($0.rule, $0.line) } == [5, 6, 7, 8, 9, 13, 14, 15, 16, 19, 20].map { RuleLine("ios/raw-declaration", $0) }
            + [RuleLine("ios/registry-only", 21)])
        let uses = response.findings.filter { $0.file == files[1] }
        #expect(uses.map { RuleLine($0.rule, $0.line) } == flaggedLines.map { RuleLine("ios/registry-only", $0) })
        // A gradient's raw colours are each reported.
        #expect(uses.filter { $0.line == 11 }.map(\.snippet) == [".blue", ".red"])
        #expect(uses.first { $0.line == 13 }?.snippet == "globalGap")
    }

    @Test func aNameDeclaredNowhereInContextIsARuntimeValue() throws {
        // Without CrossFileDefs.swift, globalGap, extGap, extAccent and extFont are declared nowhere.
        let lines = flaggedLines.filter { ![13, 14, 15, 16, 29, 33].contains($0) }
        #expect(try ruleLines(["review/FalseNegatives.swift"]) == lines.map { RuleLine("ios/registry-only", $0) })
    }

    @Test func idiomaticValuesPass() throws {
        #expect(try ruleLines(["review/FalsePositives.swift"]) == [])
        #expect(try ruleLines(["Rulings.swift"]) == [])
    }

    @Test func stringProbes() throws {
        #expect(try ruleLines(["review/StringProbes.swift"]) == [
            RuleLine("ios/text-unlocalized", 11),
            RuleLine("ios/text-unlocalized", 12),
            RuleLine("ios/text-unlocalized", 13),
            RuleLine("ios/text-unlocalized", 15),
            RuleLine("ios/text-unlocalized", 16),
            RuleLine("ios/text-unlocalized", 18),
            RuleLine("ios/a11y-unlocalized", 19),
            RuleLine("ios/a11y-unlocalized", 20),
            RuleLine("ios/text-verbatim", 21),
            RuleLine("ios/text-unlocalized", 23),
            RuleLine("ios/a11y-unlocalized", 32),
            RuleLine("ios/a11y-unlocalized", 33),
            RuleLine("ios/a11y-unlocalized", 36),
        ])
    }

    @Test func suppressionProbes() throws {
        let response = try checkFixtures(["review/SuppressionProbes.swift"])
        #expect(response.findings.allSatisfy { $0.rule == "ios/inline-suppression" })
        #expect(response.findings.map(\.line) == [3, 4, 6, 7, 11, 12, 15, 16, 17, 18])
        #expect(response.findings.compactMap(\.suppression) == [
            Suppression(marker: "swiftlint:disable foo", reason: nil),
            Suppression(marker: "swiftlint:disable all", reason: nil),
            Suppression(marker: "swiftlint:disable:this x", reason: "block reason"),
            Suppression(marker: "swiftlint:disable:next foo", reason: nil),
            Suppression(marker: "swiftlint:disable bar", reason: nil),
            Suppression(marker: "swiftlint:disable baz", reason: nil),
            Suppression(marker: "swiftlint:disable:next one", reason: "two"),
            Suppression(marker: "swiftlint:disable:next two", reason: nil),
            Suppression(marker: "swiftlint:disable:next three", reason: nil),
            Suppression(marker: "swiftlint:disable:next four", reason: "spaced reason"),
        ])
    }

    @Test func nestedFolderPathIsReportedExactly() throws {
        let path = "review/My Folder/\u{00C9}cran \u{00FC}.swift"
        let response = try checkFixtures([path])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/registry-only", 3),
            RuleLine("ios/text-verbatim", 3),
        ])
        #expect(response.findings.allSatisfy { Array($0.file.unicodeScalars) == Array(path.unicodeScalars) })
    }

    @Test func addedRulesAndKindMatching() throws {
        let response = try checkFixtures(["Additions.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [7, 8, 9, 9, 10, 11, 12, 19].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            ".red", ".blue", "100", "80", "0.3", "Color(.systemBackground)",
            // `CardLayout.padding(13)` is a call on a type, not the padding modifier, so `13` isn't reported.
            "CardLayout.padding(13)", "13",
        ])
    }
}
