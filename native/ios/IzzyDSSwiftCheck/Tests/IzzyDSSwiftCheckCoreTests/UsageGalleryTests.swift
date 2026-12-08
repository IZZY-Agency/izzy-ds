import Testing
import IzzyDSSwiftCheckCore

@Suite struct UsageGalleryTests {
    @Test func usageListsEachRegistrySymbolOncePerFile() throws {
        let response = try checkFixtures(["UsageTwice.swift"])
        #expect(response.usage == ["UsageTwice.swift": ["Color.ds.textDefault", "DS.Space.inlineMd"]])
        #expect(response.findings == [])
    }

    @Test func literalGalleryStatesAreExtractedAndNonLiteralOnesFail() throws {
        let response = try checkFixtures(["GalleryStates.swift"])
        #expect(response.gallery == [
            GalleryEntry(component: "Button", state: "default", file: "GalleryStates.swift", line: 8),
        ])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/gallery-non-literal", 9),
        ])
        #expect(response.findings.first?.snippet == "name")
    }

    @Test func galleryCoversContextFilesWhileFindingsAndUsageCoverOnlyFiles() throws {
        let response = try checkFixtures(
            ["GalleryStates.swift"],
            context: ["GalleryContextOnly.swift", "GalleryStates.swift"]
        )
        #expect(response.gallery == [
            GalleryEntry(component: "Card", state: "raised", file: "GalleryContextOnly.swift", line: 8),
            GalleryEntry(component: "Button", state: "default", file: "GalleryStates.swift", line: 8),
        ])
        #expect(response.findings.map(\.file) == ["GalleryStates.swift"])
        #expect(Array(response.usage.keys) == ["GalleryStates.swift"])
    }

    @Test func nonASCIIFileNameIsReportedExactly() throws {
        let name = "\u{00C9}cran Test.swift"
        let response = try checkFixtures([name])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [RuleLine("ios/text-verbatim", 6)])
        let file = try #require(response.findings.first?.file)
        #expect(Array(file.unicodeScalars) == Array(name.unicodeScalars))
        #expect(Array(response.usage.keys.first?.unicodeScalars ?? "".unicodeScalars) == Array(name.unicodeScalars))
    }
}
