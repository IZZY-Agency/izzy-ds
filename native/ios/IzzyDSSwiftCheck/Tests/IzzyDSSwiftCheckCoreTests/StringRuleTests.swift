import Testing
import IzzyDSSwiftCheckCore

@Suite struct StringRuleTests {
    @Test func verbatimAndUnlocalizedTextFail() throws {
        let response = try checkFixtures(["TextRules.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/text-verbatim", 9),
            RuleLine("ios/text-unlocalized", 10),
        ])
        #expect(response.findings.map(\.snippet) == ["Text(verbatim: \"x\")", "Text(name)"])
    }

    @Test func memberDeclaredAsLocalizedStringResourceInAnotherContextFilePasses() throws {
        #expect(try ruleLines(["TextItemTitle.swift"], context: ["ItemModel.swift", "TextItemTitle.swift"]) == [])
        // Without the declaring file in context, the same use is unlocalised.
        #expect(try ruleLines(["TextItemTitle.swift"]) == [RuleLine("ios/text-unlocalized", 8)])
    }

    @Test func localizedTextFormsPass() throws {
        #expect(try ruleLines(["TextLocalized.swift"]) == [])
    }

    @Test func accessibilityLiteralsPassButStringValueAndUIKitLiteralFail() throws {
        let response = try checkFixtures(["Accessibility.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/a11y-unlocalized", 15),
            RuleLine("ios/a11y-unlocalized", 22),
        ])
        #expect(response.findings.map(\.snippet) == ["label", "view.accessibilityLabel = \"Close\""])
        #expect(response.findings.map(\.symbol) == ["CloseButton.body", "CloseView.configure"])
    }
}
