import Foundation
import Testing
import IzzyDSSwiftCheckCore

/// The `scan` subcommand (Plan 5 Task 9). Every source written here is a test input, written to a fresh temp folder.
private func scanSources(_ files: [String: String]) throws -> ScanResponse {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-scan-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    for (name, text) in files {
        let url = root.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url)
    }
    return try runScan(ScanRequest(version: 1, root: root.path, files: files.keys.sorted()))
}

/// One file's answer.
private func scanOne(_ text: String, name: String = "View.swift") throws -> ScanFile {
    try #require(scanSources([name: text]).files[name])
}

private struct Dim: Equatable, CustomStringConvertible {
    let value: String, context: String, line: Int
    init(_ value: String, _ context: String, _ line: Int) { self.value = value; self.context = context; self.line = line }
    var description: String { "(\(value), \(context), \(line))" }
}

private func dims(_ file: ScanFile) -> [Dim] {
    file.values.filter { $0.type == "dimension" }.map { Dim($0.value ?? "?", $0.context, $0.line) }
}

private func skipLines(_ file: ScanFile) -> [Int] { file.skipped.map(\.line) }

@Suite struct ScanTests {
    // MARK: colours

    @Test func swiftUIColorWithNumberLiteralsIsAnSRGBColour() throws {
        let file = try scanOne("""
        import SwiftUI
        let a = Color(red: 0.2, green: 0.4, blue: 0.6)
        let b = Color(.sRGB, red: 1, green: 0, blue: 0.5, opacity: 0.5)
        """)
        #expect(file.values == [
            ScanValue(type: "color", context: "color", line: 2, color: ScanColor(colorSpace: "srgb", components: [0.2, 0.4, 0.6], alpha: 1)),
            ScanValue(type: "color", context: "color", line: 3, color: ScanColor(colorSpace: "srgb", components: [1, 0, 0.5], alpha: 0.5)),
        ])
        #expect(file.skipped == [])
    }

    @Test func uiKitColourAndColorLiteral() throws {
        let file = try scanOne("""
        import UIKit
        let a = UIColor(red: 0.1, green: 0.2, blue: 0.3, alpha: 1.0)
        let b = #colorLiteral(red: 0.5, green: 0.25, blue: 0, alpha: 1)
        """)
        #expect(file.values.map(\.color) == [
            ScanColor(colorSpace: "srgb", components: [0.1, 0.2, 0.3], alpha: 1),
            ScanColor(colorSpace: "srgb", components: [0.5, 0.25, 0], alpha: 1),
        ])
        #expect(file.values.map(\.line) == [2, 3])
    }

    @Test func displayP3ColoursCarryTheirSpace() throws {
        let file = try scanOne("""
        let a = Color(.displayP3, red: 0.2, green: 0.4, blue: 0.6)
        let b = UIColor(displayP3Red: 0.2, green: 0.4, blue: 0.6, alpha: 1)
        """)
        #expect(file.values.map(\.color?.colorSpace) == ["display-p3", "display-p3"])
    }

    @Test func aDivisionOfTwoNumberLiteralsIsReadExactly() throws {
        let file = try scanOne("""
        let a = Color(red: 120/255, green: 0 / 255.0, blue: 255/255)
        let b = Color(red: 120/0, green: 0, blue: 0)
        """)
        #expect(file.values.map(\.color?.components) == [[120.0 / 255.0, 0, 1]])
        #expect(file.skipped.map(\.line) == [2])
        #expect(file.skipped.first?.reason.contains("division by zero") == true)
    }

    @Test func coloursThatCannotBeReadExactlyAreSkippedWithAReason() throws {
        let file = try scanOne("""
        let k = 0.5
        let a = Color(red: k, green: 0, blue: 0)
        let b = Color(red: -0.1, green: 0, blue: 0)
        let c = Color(red: 1.5, green: 0, blue: 0)
        let d = Color(.sRGBLinear, red: 0.5, green: 0, blue: 0)
        let e = Color(white: 0.5)
        let f = Color(hue: 0.5, saturation: 1, brightness: 1)
        let g = Color(red: 0.5, green: 0, blue: 0).opacity(0.5)
        let h = Color(red: 0.5 * 2, green: 0, blue: 0)
        let i = UIColor(white: 0.5, alpha: 1)
        let j = Color(space, red: 0.5, green: 0, blue: 0)
        let l = Color(red: 0x10, green: 0, blue: 0)
        """)
        #expect(file.values == [])
        #expect(skipLines(file) == [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
        let reasons = file.skipped.map(\.reason)
        #expect(reasons[0].contains("not a number literal"))
        #expect(reasons[1].contains("negative"))
        #expect(reasons[2].contains("outside 0"))
        #expect(reasons[3].contains("linear"))
        #expect(reasons[4].contains("white"))
        #expect(reasons[5].contains("hue"))
        #expect(reasons[6].contains(".opacity"))
        #expect(file.skipped[0].snippet == "Color(red: k, green: 0, blue: 0)")
    }

    @Test func colourCallsWithoutComponentsAreNotValues() throws {
        let file = try scanOne("""
        let a = Color("Brand")
        let b = Color(uiColor: .red)
        let c = Color.ds.textDefault
        """)
        #expect(file.values == [])
        #expect(file.skipped == [])
    }

    // MARK: dimensions

    @Test func paddingAndSpacing() throws {
        let file = try scanOne("""
        VStack(spacing: 8) {
            Text("a").padding(13)
            Text("b").padding(.horizontal, 13.50)
            Text("c").padding(1_000)
            Text("d").padding(.horizontal)
            Text("e").padding()
            Text("f").padding(gap)
            Text("g").padding(DS.Space.inlineMd)
        }
        Grid(horizontalSpacing: 4, verticalSpacing: 6) {}
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 2)]) {}
        """)
        #expect(dims(file) == [
            Dim("8px", "spacing", 1), Dim("13px", "spacing", 2), Dim("13.5px", "spacing", 3), Dim("1000px", "spacing", 4),
            Dim("4px", "spacing", 10), Dim("6px", "spacing", 10), Dim("2px", "spacing", 11),
        ])
        #expect(file.skipped == [])
    }

    @Test func sizeRadiusAndFontSize() throws {
        let file = try scanOne("""
        Text("a")
            .frame(width: 30, height: 40.0)
            .frame(maxWidth: .infinity, minHeight: 44)
            .font(.system(size: 17))
            .font(.custom("Inter", size: 15, relativeTo: .body))
        RoundedRectangle(cornerRadius: 8)
        Rectangle().clipShape(.rect(cornerRadius: 3)).cornerRadius(6)
        let f = Font.system(size: 12, weight: .bold)
        """)
        #expect(dims(file) == [
            Dim("30px", "size", 2), Dim("40px", "size", 2), Dim("44px", "size", 3),
            Dim("17px", "font size", 4), Dim("15px", "font size", 5),
            Dim("8px", "radius", 6), Dim("3px", "radius", 7), Dim("6px", "radius", 7),
            Dim("12px", "font size", 8),
        ])
    }

    @Test func uiKitFontSizes() throws {
        let file = try scanOne("""
        let a = UIFont.systemFont(ofSize: 15)
        let b = UIFont(name: "Inter", size: 13)
        let c = UIFont.boldSystemFont(ofSize: 11, weight: .bold)
        let d = Other.systemFont(ofSize: 9)
        """)
        #expect(dims(file) == [Dim("15px", "font size", 1), Dim("13px", "font size", 2), Dim("11px", "font size", 3)])
    }

    @Test func numbersThatCannotBeReadExactlyAreSkippedWithAReason() throws {
        let file = try scanOne("""
        Text("a").padding(-4)
        Text("b").padding(0x10)
        Text("c").padding(1e3)
        Text("d").padding(on ? 8 : 12)
        Text("e").frame(width: 8 * 2)
        Text("f").padding(0)
        """)
        #expect(dims(file) == [Dim("0px", "spacing", 6)])
        #expect(skipLines(file) == [1, 2, 3, 4, 5])
        let reasons = file.skipped.map(\.reason)
        #expect(reasons[0].contains("negative"))
        #expect(reasons[1].contains("decimal"))
        #expect(reasons[2].contains("decimal"))
        #expect(reasons[3].contains("expression"))
        #expect(file.skipped[3].snippet == "on ? 8 : 12")
    }

    // MARK: positions and files

    @Test func linesCountMultiByteCharactersAndCRLF() throws {
        let text = "// \u{00C9}cran \u{1F600} caf\u{00E9}\r\nlet t = \"\u{00E9}\u{00E9}\u{00E9}\"\r\n\r\nText(t).padding(13)\r\n"
        let file = try scanOne(text, name: "\u{00C9}cran Test.swift")
        #expect(dims(file) == [Dim("13px", "spacing", 4)])
    }

    @Test func fileNamesWithSpacesAndNonASCIIAreAnsweredAsAsked() throws {
        let name = "App/\u{00C9}cran Test.swift"
        let response = try scanSources([name: "Text(\"a\").padding(5)\n"])
        #expect(Array(response.files.keys) == [name])
    }

    @Test func aFileThatDoesNotParseImportsNothingAndSaysWhere() throws {
        let file = try scanOne("""
        import SwiftUI
        let a = Color(red: 0.2, green: 0.4, blue: 0.6)
        struct V: View {
            var body: some View { Text("a").padding(13
        }
        """)
        #expect(file.values == [])
        #expect(file.syntaxError != nil)
        #expect(file.syntaxError! >= 4)
    }

    @Test func disableCommentsAndUIKitViews() throws {
        let file = try scanOne("""
        import UIKit
        // swiftlint:disable:next izzy_ds_raw_padding
        final class Card: UIView {} // swiftlint:disable:this force_cast
        let s = "swiftlint:disable not a comment"
        """)
        #expect(file.disableComments == 2)
        #expect(file.uikitView)
        let controller = try scanOne("import UIKit\nclass Screen: UITableViewController {}\n")
        #expect(controller.uikitView)
        let plain = try scanOne("import UIKit\nlet c = UIColor.red\n")
        #expect(!plain.uikitView)
        let swiftUI = try scanOne("import SwiftUI\nclass Model: UIView {}\n")
        #expect(!swiftUI.uikitView)
    }

    // MARK: the request

    @Test func malformedRequestsAreRefused() throws {
        func refused(_ json: String) -> String? {
            do {
                _ = try runScan(requestData: Data(json.utf8))
                return nil
            } catch let error as CheckError {
                return error.message
            } catch {
                return "\(error)"
            }
        }
        #expect(refused(#"{"version":2,"root":"/x","files":[]}"#)?.contains("version 2") == true)
        #expect(refused(#"{"version":1,"root":"x","files":[]}"#)?.contains("absolute") == true)
        #expect(refused(#"{"version":1,"root":"/x","files":["/a.swift"]}"#)?.contains("repo-relative") == true)
        #expect(refused(#"{"version":1,"root":"/x","files":["../a.swift"]}"#)?.contains("repo-relative") == true)
        #expect(refused(#"{"version":1,"root":"/x","files":[],"extra":1}"#)?.contains("extra") == true)
        #expect(refused(#"{"version":1,"root":"/x"}"#)?.contains("files") == true)
        #expect(refused(#"{"version":1,"root":"/nonexistent-izzy","files":["a.swift"]}"#)?.contains("can't read a.swift") == true)
    }

    @Test func cliScanReadsTheRequestFromStdin() throws {
        let request = try JSONEncoder().encode(ScanRequest(version: 1, root: Fixtures.dir, files: ["PaddingLiteral.swift"]))
        let run = try CLIRun(["scan", "--request", "-"], stdin: request)
        #expect(run.status == 0)
        #expect(run.stderr == "")
        let response = try JSONDecoder().decode(ScanResponse.self, from: run.stdout)
        #expect(response.version == 1)
        #expect(Array(response.files.keys) == ["PaddingLiteral.swift"])
        let bad = try CLIRun(["scan", "--request", "-"], stdin: Data("{}".utf8))
        #expect(bad.status == 2)
        #expect(bad.stderr.hasPrefix("izzy-ds-swift-check: malformed request"))
    }
}
