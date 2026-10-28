import Foundation
import IzzyDSSwiftCheckCore

/// Generated inputs for the performance tests (rows H4, J4, J9). Every generated file is a test input.
/// The full 2000-view app run is gated behind `IZZY_DS_PERF=1`, so the 1.5× budget against 777592e can be
/// re-measured on demand without slowing the normal suite.
enum SyntheticInputs {
    /// A reverse-order forwarding chain through explicit initializers: `V0(spacing:)` stores its value as `gap`
    /// and passes it to `V1(spacing:)`, and so on; the last view pads with it, and `Root` passes `13` to `V0`.
    static func forwardingChain(_ count: Int) -> [String: String] {
        var source = "// test input: a generated forwarding chain (rows H4, J9)\nimport SwiftUI\n"
        for index in 0..<count {
            let body = index == count - 1 ? "Text(\"x\").padding(gap)" : "V\(index + 1)(spacing: gap)"
            source += "struct V\(index): View { let gap: CGFloat; init(spacing: CGFloat) { self.gap = spacing }; var body: some View { \(body) } }\n"
        }
        source += "struct Root: View { var body: some View { V0(spacing: 13) } }\n"
        return ["Chain.swift": source]
    }

    /// `let g0: CGFloat = DS.Space.inlineMd`, then `let gK: CGFloat = gK-1 + gK-1`: each value refers to the
    /// previous one twice, which made an unmemoised runtime check exponential (J4).
    static func doublingChain(_ count: Int) -> [String: String] {
        var source = "// test input: a generated doubling chain (row J4)\nimport SwiftUI\n"
        source += "enum Doubling {\n    static let g0: CGFloat = DS.Space.inlineMd\n"
        for index in 1...count {
            source += "    static let g\(index): CGFloat = g\(index - 1) + g\(index - 1)\n"
        }
        source += "}\n"
        return ["Doubling.swift": source]
    }

    /// `count` views that each declare a helper of the same name (`spacing()`) and pad with it, so a by-name
    /// lookup of every helper at every use was quadratic (L1).
    static func sharedHelpers(_ count: Int) -> [String: String] {
        var source = "// test input: generated views with shared helper names (row L1)\nimport SwiftUI\n"
        for index in 0..<count {
            source += "struct Helper\(index): View { let compact: Bool; func spacing() -> CGFloat { compact ? DS.Space.inlineMd : 0 }; "
            source += "var body: some View { Text(\"h\").padding(spacing()) } }\n"
        }
        return ["Helpers.swift": source]
    }

    /// A view whose helper `hK()` returns `flag ? hK-1() : hK-1()` down to `h0()`, a token, so judging `hN()`
    /// without memoising every helper's verdict takes 2^N steps (M9).
    static func helperFanOut(_ count: Int) -> [String: String] {
        var source = "// test input: generated nested helper fan-out (row M9)\nimport SwiftUI\n"
        source += "struct FanOut: View {\n    let flag: Bool\n    func h0() -> CGFloat { DS.Space.inlineMd }\n"
        for index in stride(from: 1, through: count, by: 1) {
            source += "    func h\(index)() -> CGFloat { flag ? h\(index - 1)() : h\(index - 1)() }\n"
        }
        source += "    var body: some View { Text(\"f\").padding(h\(count)()) }\n}\n"
        return ["FanOut.swift": source]
    }

    /// A synthetic app of `views` screens spread evenly over `files` files. Each screen forwards its `gap`,
    /// `tint` and `title` to the next and uses only tokens, so the run has no findings (J9).
    static func app(views: Int, files: Int) -> [String: String] {
        let perFile = views / files
        var result: [String: String] = [:]
        for file in 0..<files {
            var lines = ["// test input: a generated synthetic app file (row J9)", "import SwiftUI"]
            for offset in 0..<perFile {
                let index = file * perFile + offset
                let next = index + 1 < views ? "Screen\(index + 1)(gap: gap, tint: tint, title: title)" : "Text(\"end\")"
                lines += [
                    "struct Screen\(index): View {",
                    "    let gap: CGFloat",
                    "    let tint: Color",
                    "    let title: LocalizedStringKey",
                    "    @State private var expanded = false",
                    "    var spacing: CGFloat { gap }",
                    "    var body: some View {",
                    "        VStack(spacing: DS.Space.inlineMd) {",
                    "            Text(title).font(Font.ds.body).foregroundStyle(tint)",
                    "            HStack(spacing: spacing) { Text(\"a\").padding(gap); Spacer() }",
                    "            \(next)",
                    "        }",
                    "        .padding(DS.Space.inlineMd)",
                    "        .background(Color.ds.surfaceRaised, in: RoundedRectangle(cornerRadius: DS.Radius.control))",
                    "    }",
                    "}",
                ]
            }
            lines.append("struct Entry\(file): View { var body: some View { Screen\(file * perFile)(gap: DS.Space.inlineMd, tint: Color.ds.textDefault, title: \"t\") } }")
            result["File\(file).swift"] = lines.joined(separator: "\n") + "\n"
        }
        return result
    }

    /// Writes `files` to a fresh temporary directory, checks them `runs` times and returns the best time and
    /// the last response. The directory is removed afterwards.
    static func check(_ files: [String: String], runs: Int = 1) throws -> (seconds: Double, response: CheckResponse) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-perf-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        for (name, source) in files {
            try source.write(to: dir.appendingPathComponent(name), atomically: true, encoding: .utf8)
        }
        let paths = files.keys.sorted()
        let request = CheckRequest(version: 1, root: dir.path, files: paths, contextFiles: paths,
                                   registry: Fixtures.registry, rules: Fixtures.rules)
        var best = Double.infinity
        var response = CheckResponse(version: 1, findings: [], usage: [:], gallery: [])
        for _ in 0..<runs {
            let start = ContinuousClock.now
            response = try runCheck(request)
            let elapsed = ContinuousClock.now - start
            best = min(best, Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18)
        }
        return (best, response)
    }
}
