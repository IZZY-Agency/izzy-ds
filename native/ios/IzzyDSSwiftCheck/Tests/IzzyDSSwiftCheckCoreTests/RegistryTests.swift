import Foundation
import Testing
@testable import IzzyDSSwiftCheckCore

/// The `registry` subcommand (Plan 5 Task 10, review L02). Every source here is a test input.
private func registry(_ text: String) throws -> RegistryResponse {
    try runRegistry(RegistryRequest(version: registryVersion, file: "App/IzzyGalleryStates.swift", text: text))
}

/// The file the install creates (templates.ts galleryStatesSwift), as a test input.
private let template = """
import SwiftUI
import IzzyDSGallery

enum IzzyGalleryStates: IzzyGalleryRegistry {
#if DEBUG
    static let states: [IzzyGalleryState] = []
#else
    static let states: [IzzyGalleryState] = []
#endif
}

"""

@Suite struct RegistryTests {
    @Test func aTopLevelTypeNamedIzzyGalleryStatesIsADeclaration() throws {
        let declared = [
            template,
            "enum IzzyGalleryStates {}\n",
            "public struct IzzyGalleryStates: IzzyGalleryRegistry { static let states: [IzzyGalleryState] = [] }\n",
            "final class IzzyGalleryStates {}\n",
            "actor IzzyGalleryStates {}\n",
            "typealias IzzyGalleryStates = MyStates\n",
            "enum `IzzyGalleryStates` {}\n",
            "#if DEBUG\nenum IzzyGalleryStates {}\n#endif\n",
            "#if os(iOS)\n#if DEBUG\nenum IzzyGalleryStates {}\n#endif\n#endif\n",
        ]
        for text in declared {
            #expect(try registry(text) == RegistryResponse(version: 1, declared: true, message: nil), "\(text)")
        }
    }

    @Test func aCommentAStringAUseOrANestedTypeIsNot() throws {
        let not: [(String, String)] = [
            ("a commented-out declaration", "import SwiftUI\n// enum IzzyGalleryStates: IzzyGalleryRegistry {}\n"),
            ("a block comment", "/* enum IzzyGalleryStates {} */\n"),
            ("a string", "let s = \"enum IzzyGalleryStates {}\"\n"),
            ("the modifier on one line", "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { V().izzyDSGallery(IzzyGalleryStates.self) } } }\n"),
            ("the modifier over several lines", "import SwiftUI\n@main struct A: App {\n    var body: some Scene {\n        WindowGroup {\n            ContentView()\n                .izzyDSGallery(\n                    IzzyGalleryStates.self\n                )\n        }\n    }\n}\n"),
            ("a nested type", "struct Outer { enum IzzyGalleryStates {} }\n"),
            ("an extension", "extension IzzyGalleryStates {}\n"),
            ("another name", "enum IzzyGalleryStatesV2 {}\n"),
            ("a variable", "let IzzyGalleryStates = 1\n"),
        ]
        for (name, text) in not {
            #expect(try registry(text) == RegistryResponse(version: 1, declared: false, message: nil), "\(name)")
        }
    }

    @Test func aSyntaxErrorSaysWhereAndDeclaresNothing() throws {
        let r = try registry("import SwiftUI\nenum IzzyGalleryStates {\n")
        #expect(r.declared == false)
        #expect(r.message == "it has a syntax error at line 2") // the unclosed brace's line
    }

    @Test func theRequestIsStrict() throws {
        #expect(throws: CheckError.self) { try runRegistry(RegistryRequest(version: 2, file: "a.swift", text: "")) }
        let extra = Data(#"{"version":1,"file":"a.swift","text":"","name":"X"}"#.utf8)
        #expect(throws: CheckError("malformed request: unknown key \"name\"")) { try runRegistry(requestData: extra) }
        let missing = Data(#"{"version":1,"file":"a.swift"}"#.utf8)
        #expect(throws: CheckError.self) { try runRegistry(requestData: missing) }
        let answer = try runRegistry(requestData: Data(#"{"version":1,"file":"a.swift","text":"enum IzzyGalleryStates {}\n"}"#.utf8))
        #expect(String(decoding: answer, as: UTF8.self) == "{\n  \"declared\" : true,\n  \"version\" : 1\n}\n")
    }
}
