import Testing
import IzzyDSSwiftCheckCore

/// Issue #148: `ios/text-unlocalized` judged `Text(name)` by every declaration of the name in every context file, so a
/// private `var label: some View` in one file failed `Text(label)` of a LocalizedStringResource member in others.
/// Each case that no longer decides has a twin of the same shape, truly unlocalised, that is still reported.
@Suite struct Issue148Tests {
    private func findings(_ files: [String], context: [String]) throws -> [Finding] {
        try checkFixtures(files.map { "issue148/\($0)" }, context: context.map { "issue148/\($0)" })
            .findings.filter { $0.rule == "ios/text-unlocalized" }
    }

    @Test func theExampleShapePassesDespiteAnotherTypesPrivateViewLabel() throws {
        let files = ["Button148.swift", "EmptyState148.swift"]
        #expect(try findings(files, context: files).map(\.line) == [])
    }

    @Test func theSameShapeWithStringsIsStillReportedAndNamesItsDeclaration() throws {
        let files = ["EmptyStateString148.swift", "Button148.swift"]
        let got = try findings(files, context: files)
        #expect(got.map { "\($0.file):\($0.line)" } == ["issue148/EmptyStateString148.swift:8", "issue148/EmptyStateString148.swift:12"])
        #expect(got.first?.message.contains("issue148/EmptyStateString148.swift:5") == true)
        #expect(got.last?.message.contains("issue148/EmptyStateString148.swift:11") == true)
        #expect(got.allSatisfy { !$0.message.contains("Button148") })
    }

    @Test func anInternalMemberAnExtensionInAnotherFileAddsStillDecides() throws {
        let got = try findings(["ExtensionLabel148.swift"], context: ["ExtensionLabel148.swift", "ExtensionLabelDecl148.swift"])
        #expect(got.map(\.line) == [6])
        #expect(got.first?.message.contains("issue148/ExtensionLabelDecl148.swift:3") == true)
    }

    @Test func privateAndFileprivateDeclarationsInAnotherFileAndOtherTypesMembersDontDecide() throws {
        #expect(try findings(["Inherited148.swift"], context: ["Inherited148.swift", "PrivateTitle148.swift"]).map(\.line) == [])
    }

    @Test func anInternalDeclarationElsewhereStillDecidesAndIsNamed() throws {
        let got = try findings(["Inherited148.swift"], context: ["Inherited148.swift", "PublicTitle148.swift"])
        #expect(got.map(\.line) == [13])
        #expect(got.first?.message.contains("issue148/PublicTitle148.swift:6") == true)
    }

    @Test func aPrivateDeclarationInTheSameFileStillDecides() throws {
        let got = try findings(["SameFilePrivate148.swift"], context: ["SameFilePrivate148.swift"])
        #expect(got.map(\.line) == [17])
        #expect(got.first?.message.contains("issue148/SameFilePrivate148.swift:12") == true)
    }

    @Test func aMemberThroughAValueOfUnknownTypeIgnoresLocalsButNotMembers() throws {
        // `let title = "local.title"` in another function can't be `row.title`.
        #expect(try findings(["RowTitle148.swift"], context: ["RowTitle148.swift"]).map(\.line) == [])
        // An internal String member of another type can be: the checker can't tell `row`'s type.
        let got = try findings(["RowTitle148.swift"], context: ["RowTitle148.swift", "PrivateTitle148.swift"])
        #expect(got.map(\.line) == [15])
        #expect(got.first?.message.contains("issue148/PrivateTitle148.swift:12") == true)
    }
}
