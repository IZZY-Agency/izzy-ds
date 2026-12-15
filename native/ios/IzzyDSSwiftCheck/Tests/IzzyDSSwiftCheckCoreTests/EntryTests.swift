import Foundation
import Testing
@testable import IzzyDSSwiftCheckCore

/// The `entry` subcommand (Plan 5 Task 10). Every source here is a test input.
private func entry(_ text: String) throws -> EntryResponse {
    try runEntry(EntryRequest(version: 1, file: "App/FixtureApp.swift", text: text))
}

/// The UTF-8 byte offset just after the first occurrence of `marker` in `text`.
private func offset(after marker: String, in text: String) throws -> Int {
    let range = try #require(text.range(of: marker))
    return text[..<range.upperBound].utf8.count
}

private let caseA = "import SwiftUI\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n"
private let caseB = "import SwiftUI\n// \u{00C9}cran d'accueil\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n"

@Suite struct EntryTests {
    @Test func caseAIsFoundAfterTheRootView() throws {
        let r = try entry(caseA)
        #expect(r == EntryResponse(version: 1, found: true, importLine: 1, modifierOffset: 96, galleryImported: false, message: nil))
    }

    @Test func caseBCountsUTF8Bytes() throws {
        let r = try entry(caseB)
        #expect(r.found && r.importLine == 1 && r.modifierOffset == 116)
    }

    @Test func crlfAndAnEmojiBeforeTheInsertionPoint() throws {
        let text = "import SwiftUI\r\nimport Observation\r\n// \u{1F3E0} home\r\n@main\r\nstruct FixtureApp: App {\r\n    var body: some Scene {\r\n        WindowGroup {\r\n            RootView(title: \"\u{1F600}\")\r\n                .tint(.blue)\r\n        }\r\n    }\r\n}\r\n"
        let r = try entry(text)
        #expect(r.found && r.importLine == 2)
        #expect(r.modifierOffset == (try offset(after: ".tint(.blue)", in: text)))
    }

    @Test func anImportInsideIfIsNotTheLastImportAndTheGalleryImportIsSeen() throws {
        let text = "import SwiftUI\nimport IzzyDSGallery\n#if canImport(UIKit)\nimport UIKit\n#endif\n@main struct A: SwiftUI.App { var body: some Scene { WindowGroup { V() } } }\n"
        let r = try entry(text)
        #expect(r.found && r.importLine == 2 && r.galleryImported)
    }

    @Test func refusesEveryOtherShape() throws {
        let shapes: [(String, String)] = [
            ("two statements", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { let x = 1\n V(x) } } }\n"),
            ("several scenes", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { V() }\n Settings { S() } } }\n"),
            ("#if around the body", "import SwiftUI\n@main struct A: App {\n#if os(iOS)\n var body: some Scene { WindowGroup { V() } }\n#endif\n}\n"),
            ("#if in the closure", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup {\n#if DEBUG\n V()\n#endif\n } } }\n"),
            ("body built elsewhere", "import SwiftUI\n@main struct A: App { var body: some Scene { makeScene() } }\n"),
            ("stored body", "import SwiftUI\n@main struct A: App { let body = WindowGroup { V() } }\n"),
            ("delegate adaptor", "import SwiftUI\n@main struct A: App { @UIApplicationDelegateAdaptor var d: D\n var body: some Scene { WindowGroup { V() } } }\n"),
            ("@main on an extension", "import SwiftUI\nstruct A: App { var body: some Scene { WindowGroup { V() } } }\n@main extension A {}\n"),
            ("not an App", "import WidgetKit\n@main struct W: WidgetBundle { var body: some Widget { Clock() } }\n"),
            ("two @main", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { V() } } }\n@main struct B: App { var body: some Scene { WindowGroup { V() } } }\n"),
            ("an if expression", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { if flag { V() } else { W() } } } }\n"),
            ("no trailing closure", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup(content: { V() }) } }\n"),
            ("a scene modifier", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { V() }.commands { } } }\n"),
            ("@main inside #if", "import SwiftUI\n#if os(iOS)\n@main struct A: App { var body: some Scene { WindowGroup { V() } } }\n#endif\n"),
        ]
        for (name, text) in shapes {
            let r = try entry(text)
            #expect(!r.found, "\(name)")
            #expect(r.modifierOffset == 0 && (r.message ?? "").isEmpty == false, "\(name)")
        }
    }

    @Test func aSyntaxErrorNamesItsLine() throws {
        let r = try entry("import SwiftUI\n@main struct A: App {\n var body: some Scene { WindowGroup { V( } }\n")
        #expect(!r.found)
        #expect(r.message?.contains("line 3") == true)
    }

    @Test func theRequestIsStrict() throws {
        #expect(throws: CheckError.self) { try runEntry(requestData: Data(#"{"version":1,"file":"a.swift","text":"","root":"/"}"#.utf8)) }
        #expect(throws: CheckError.self) { try runEntry(requestData: Data(#"{"version":2,"file":"a.swift","text":""}"#.utf8)) }
        let out = try runEntry(requestData: Data(#"{"version":1,"file":"a.swift","text":"import SwiftUI\n"}"#.utf8))
        #expect(String(decoding: out, as: UTF8.self).hasSuffix("}\n"))
    }
}
