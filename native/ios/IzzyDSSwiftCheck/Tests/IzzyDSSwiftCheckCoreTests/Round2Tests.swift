import Testing
import SwiftSyntax
@testable import IzzyDSSwiftCheckCore

/// Fix round 2: the controller's rulings R1–R5 and the re-review items (`Fixtures/round2/`).
@Suite struct Round2Tests {
    @Test func parametersAndValuelessBindingsAreRuntimeValues() throws {
        #expect(try ruleLines(["round2/RuntimeValues.swift"]) == [])
    }

    @Test func rawArgumentsAtCallSites() throws {
        let response = try checkFixtures(["round2/CallSites.swift"])
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [15, 15, 18, 18, 19, 19].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            ".red", "13",
            "-2.5", "Color(red: 1, green: 0, blue: 0)",
            "24", "EdgeInsets(top: 13, leading: 0, bottom: 0, trailing: 0)",
        ])
    }

    @Test func zeroForwardingGettersViewsArraysGradientsNestedTypesAndVisibilityPass() throws {
        #expect(try ruleLines(["round2/Accepted.swift"]) == [])
    }

    @Test func stopsLowercaseGradientsPropertyReadsAndUIKitColorAssignmentsAreFlagged() throws {
        let response = try checkFixtures(["round2/Flagged.swift"])
        // Round 3: line 6's `.init(color: .orange, …)` is a `Gradient.Stop` by its annotation (F5), and
        // line 13's `Color.ds.textDefault.gradient` is an argument-less read off a registry colour (R6b).
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [5, 6, 11, 12, 20, 21, 22].map { RuleLine("ios/registry-only", $0) })
        #expect(response.findings.map(\.snippet) == [
            ".red", ".orange", "implicitStops", ".red",
            ".red", ".systemBackground", ".init(red: 1, green: 0, blue: 0, alpha: 1)",
        ])
    }

    @Test func nameResolutionIsMemoisedPerRun() throws {
        let source = try SourceFile(root: Fixtures.dir, path: "round2/Accepted.swift")
        let rules = try Rules.load(path: Fixtures.rules)
        let acceptance = Acceptance(registry: Set(Fixtures.registry), rules: rules, names: NameTable([source.declarations]))
        let use = ExprSyntax(DeclReferenceExprSyntax(baseName: .identifier("spacing")))
        #expect(acceptance.accepts(use, rules.context(for: .spacing)))
        let resolved = acceptance.resolutionCount
        #expect(resolved > 0)
        #expect(acceptance.accepts(use, rules.context(for: .spacing)))
        #expect(acceptance.resolutionCount == resolved)
    }
}
