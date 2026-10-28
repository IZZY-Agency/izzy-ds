import Testing
import IzzyDSSwiftCheckCore

@Suite struct UseRuleTests {
    @Test func paddingLiteralsFailAndTokensEdgesAndDefaultPass() throws {
        let response = try checkFixtures(["PaddingLiteral.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/registry-only", 7),
            RuleLine("ios/registry-only", 11),
        ])
        let first = try #require(response.findings.first)
        #expect(first == Finding(
            rule: "ios/registry-only",
            message: "\"13\" isn't an izzy-ds token; use a Color.ds / Font.ds / DS symbol (spec §5.2)",
            file: "PaddingLiteral.swift",
            line: 7,
            symbol: "PaddingLiteral.body",
            snippet: "13"
        ))
        #expect(first.scope == "ios")
        #expect(first.stage == "source")
    }

    @Test func localInitialisedFromTokenPasses() throws {
        #expect(try ruleLines(["LocalFromToken.swift"]) == [])
    }

    @Test func rawLocalFailsAtUseAndDeclaration() throws {
        let response = try checkFixtures(["RawLocal.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/raw-declaration", 5),
            RuleLine("ios/registry-only", 8),
        ])
        #expect(response.findings.map(\.snippet) == ["gap: CGFloat = 13", "gap"])
        #expect(response.findings.map(\.symbol) == ["RawLocal", "RawLocal.body"])
    }

    @Test func functionParameterIsARuntimeValue() throws {
        // Ruling R1: the call site is checked instead (R2, Round2Tests.rawArgumentsAtCallSites).
        #expect(try ruleLines(["ParameterUse.swift"]) == [])
    }

    @Test func frameInfinityPassesAndLiteralWidthFails() throws {
        #expect(try ruleLines(["Frame.swift"]) == [RuleLine("ios/registry-only", 8)])
    }

    @Test func rawColorFailsAndSystemMaterialPasses() throws {
        #expect(try ruleLines(["ColorArgs.swift"]) == [RuleLine("ios/registry-only", 7)])
    }

    @Test func shapeInColorArgumentIsSkippedButItsOwnCallIsChecked() throws {
        #expect(try ruleLines(["ShapeBackground.swift"]) == [RuleLine("ios/registry-only", 8)])
    }

    @Test func ternaryOfRegistryColorsPasses() throws {
        #expect(try ruleLines(["TernaryColor.swift"]) == [])
    }

    @Test func stackSpacingAndAnimationDurationFail() throws {
        #expect(try ruleLines(["StackAndAnimation.swift"]) == [
            RuleLine("ios/registry-only", 8),
            RuleLine("ios/registry-only", 11),
        ])
    }

    @Test func radiusShadowGridSpacerAndTrackingEachFailOnce() throws {
        #expect(try ruleLines(["OtherConstraints.swift"]) == [
            RuleLine("ios/registry-only", 7),
            RuleLine("ios/registry-only", 8),
            RuleLine("ios/registry-only", 9),
            RuleLine("ios/registry-only", 12),
            RuleLine("ios/registry-only", 13),
        ])
    }

    @Test func resolutionThroughGetterSelfIfSwitchAndTryButNotACycle() throws {
        #expect(try ruleLines(["Resolution.swift"]) == [
            RuleLine("ios/registry-only", 23),
            RuleLine("ios/registry-only", 24),
        ])
    }
}
