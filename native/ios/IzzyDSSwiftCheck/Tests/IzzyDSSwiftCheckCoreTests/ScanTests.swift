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

    // MARK: review codex-1 (test inputs)

    @Test func onlyTheFrameworkSRGBCaseIsSRGB() throws { // N02
        let file = try scanOne("""
        let a = Color(.sRGB, red: 1, green: 0, blue: 0)
        let b = Color(Color.RGBColorSpace.sRGB, red: 1, green: 0, blue: 0)
        let c = Color(RGBColorSpace.sRGB, red: 1, green: 0, blue: 0)
        let d = Color(SwiftUI.Color.RGBColorSpace.sRGB, red: 1, green: 0, blue: 0)
        let e = Color(Palette.sRGB, red: 1, green: 0, blue: 0)
        let f = Color(Color.RGBColorSpace.displayP3, red: 1, green: 0, blue: 0)
        let g = Color(Palette.displayP3, red: 1, green: 0, blue: 0)
        """)
        #expect(file.values.map(\.line) == [1, 2, 3, 4, 6])
        #expect(file.values.map(\.color?.colorSpace) == ["srgb", "srgb", "srgb", "srgb", "display-p3"])
        #expect(skipLines(file) == [5, 7])
        #expect(file.skipped.first?.reason.contains("Palette.sRGB") == true)
    }

    @Test func parenthesesDoNotHideOpacity() throws { // N03
        let file = try scanOne("""
        let a = (Color(red: 1, green: 0, blue: 0)).opacity(0.5)
        let b = ((Color(red: 1, green: 0, blue: 0))).opacity(0.5)
        """)
        #expect(file.values == [])
        #expect(skipLines(file) == [1, 2])
        #expect(file.skipped.allSatisfy { $0.reason.contains(".opacity") })
    }

    @Test func colorLiteralComponentsAreReadAtFloatPrecision() throws { // N04
        let file = try scanOne("""
        let a = #colorLiteral(red: 0.499999999, green: 0.2, blue: 120/255, alpha: 1)
        let b = UIColor(red: 0.499999999, green: 0.2, blue: 0, alpha: 1)
        """)
        #expect(file.values.map(\.color?.components) == [
            [Double(Float(0.499999999)), Double(Float(0.2)), Double(Float(120) / Float(255))],
            [0.499999999, 0.2, 0],
        ])
        #expect(file.values.first?.color?.components.first == 0.5)
    }

    @Test func candidatesInsideConditionalCompilationAreSkipped() throws { // N05
        let file = try scanOne("""
        #if false
        let a = Text("a").padding(99)
        #elseif DEBUG
        let b = Color(red: 1, green: 0, blue: 0)
        #else
        let c = Text("c").padding(-4)
        #endif
        let d = Text("d").padding(5)
        """)
        #expect(dims(file) == [Dim("5px", "spacing", 8)])
        #expect(skipLines(file) == [2, 4, 6])
        #expect(file.skipped[0].reason.contains("inside a conditional compilation block"))
        #expect(file.skipped[1].reason.contains("inside a conditional compilation block"))
        #expect(file.skipped[0].snippet == "99")
    }

    @Test func moduleQualifiedCallsAreReadTheSameWay() throws { // N09
        let file = try scanOne("""
        let a = SwiftUI.Color(red: 1, green: 0, blue: 0)
        let b = SwiftUI.VStack(spacing: 8) {}
        let c = UIKit.UIColor(red: 0, green: 0, blue: 1, alpha: 1)
        let d = UIKit.UIFont.systemFont(ofSize: 15)
        let e = SwiftUI.Font.system(size: 12)
        let f = SwiftUI.RoundedRectangle(cornerRadius: 4)
        let g = SwiftUI.Color(red: k, green: 0, blue: 0)
        """)
        #expect(file.values.map(\.line) == [1, 2, 3, 4, 5, 6])
        #expect(dims(file) == [Dim("8px", "spacing", 2), Dim("15px", "font size", 4), Dim("12px", "font size", 5), Dim("4px", "radius", 6)])
        #expect(skipLines(file) == [7])
    }

    @Test func anIncompleteColourSignatureIsSkipped() throws { // N10
        let file = try scanOne("""
        let a = Color(red: 1, green: 0)
        let b = Color(.sRGB, green: 0, blue: 0)
        let c = UIColor(displayP3Red: 1, green: 0, blue: 0)
        let d = #colorLiteral(red: 1, green: 0, blue: 0)
        let e = Color(red: 1, green: 0, blue: 0, alpha: 1)
        let f = Text("f").padding(items[0].insets)
        """)
        #expect(file.values == [])
        #expect(skipLines(file) == [1, 2, 3, 4, 5])
        #expect(file.skipped.allSatisfy { $0.reason.contains("red, green, blue") })
    }

    @Test func anUnreadableOrInvalidFileIsItsOwnAnswer() throws { // N17, N18
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-scan-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // test input: an invalid UTF-8 byte (0xFF) inside a string, and a valid literal after it
        try Data("let s = \"".utf8 + [0xFF] + "\"\nText(s).padding(13)\n".utf8).write(to: root.appendingPathComponent("Bad.swift"))
        try Data("Text(\"a\").padding(5)\n".utf8).write(to: root.appendingPathComponent("Good.swift"))
        let response = try runScan(ScanRequest(version: 1, root: root.path, files: ["Bad.swift", "Gone.swift", "Good.swift"]))
        let bad = try #require(response.files["Bad.swift"])
        #expect(bad.values == [] && bad.skipped == [] && bad.syntaxError == nil)
        #expect(bad.error?.contains("UTF-8") == true)
        let gone = try #require(response.files["Gone.swift"])
        #expect(gone.values == [])
        #expect(gone.error?.contains("can't be read") == true)
        #expect(dims(try #require(response.files["Good.swift"])) == [Dim("5px", "spacing", 1)])
        #expect(response.files["Good.swift"]?.error == nil)
    }

    @Test func anUnterminatedBlockCommentIsReportedWhereItOpens() throws { // N23
        let file = try scanOne("let a = 1\n/* open\nlet b = 2\nlet c = 3\nlet d = 4\n")
        #expect(file.syntaxError == 2)
    }

    @Test func uiKitViewsAreFoundByTheirSuperclass() throws { // N24
        for superclass in ["UIButton", "UILabel", "UIControl", "UIScrollView", "UIViewController", "UIKit.UIButton", "BaseCardView", "MyControl"] {
            #expect(try scanOne("import UIKit\nclass Primary: \(superclass) {}\n").uikitView, "\(superclass)")
        }
        #expect(try !scanOne("import UIKit\nclass Model: NSObject, UIViewDelegateLike {}\n").uikitView)
        #expect(try !scanOne("import UIKit\nclass Model: Codable {}\n").uikitView)
    }

    @Test func aLongModifierChainScansInLinearTime() throws { // N21
        // test input: one chain of `.padding(…)` calls. Filtering a syntax collection rebuilt the tree from the call to the
        // root, as deep as the chain, so the walk was quadratic (release build: 2,000 calls 0.45 s, 20,000 calls 45.7 s).
        // Four times the calls must take well under 16 times as long (quadratic); linear is about 4.
        @Sendable func seconds(_ calls: Int) throws -> Double {
            let chain = (0..<calls).map { ".padding(\($0 % 50))" }.joined()
            let started = Date()
            let file = try scanOne("import SwiftUI\nlet v = Text(\"a\")\(chain)\n")
            #expect(file.values.count == calls)
            return Date().timeIntervalSince(started)
        }
        // Swift Testing's threads have small stacks and a deep tree needs a deep one, as on the binary's main thread.
        nonisolated(unsafe) var times: Result<(Double, Double), Error>?
        let done = DispatchSemaphore(value: 0)
        let thread = Thread {
            times = Result { _ = try seconds(200); return (try seconds(1_500), try seconds(6_000)) }
            done.signal()
        }
        thread.stackSize = 64 << 20
        thread.start()
        done.wait()
        let (small, large) = try #require(times).get()
        #expect(large < 8 * small, "1,500 calls: \(small) s; 6,000 calls: \(large) s")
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

    @Test func colorLiteralComponentsAreParsedStraightToFloat() throws { // review codex-2, M02
        // test input: 0.4999999850988388 rounds to the Float just below 0.5 when parsed as a Float; through a Double
        // it lands on the midpoint between two Floats and rounds up to 0.5 (the byte 80 instead of 7f).
        let file = try scanOne("""
        let a = #colorLiteral(red: 0.4999999850988388, green: 0.499999999, blue: 0.4999999850988388/1, alpha: 1)
        """)
        let components = try #require(file.values.first?.color?.components)
        #expect(components == [Double(Float("0.4999999850988388")!), 0.5, Double(Float("0.4999999850988388")! / Float(1))])
        #expect(components.map { Int(($0 * 255).rounded()) } == [0x7f, 0x80, 0x7f])
    }

    @Test func aCastDoesNotHideOpacity() throws { // review codex-2, M03
        let file = try scanOne("""
        let a = (Color(red: 1, green: 0, blue: 0) as Color).opacity(0.5)
        let b = ((SwiftUI.Color(red: 1, green: 0, blue: 0) as SwiftUI.Color)).opacity(0.5)
        let c = (Color(red: 1, green: 0, blue: 0) as! Color).opacity(0.5)
        let d = (Color(red: 1, green: 0, blue: 0) as? Color)?.opacity(0.5)
        let e = Color(red: 0, green: 0, blue: 1) as Color
        """)
        #expect(file.values.map(\.line) == [5])
        #expect(skipLines(file) == [1, 2, 3, 4])
        #expect(file.skipped.allSatisfy { $0.reason.contains(".opacity") })
    }

    @Test func aColourCallWithATrailingClosureIsSkipped() throws { // review codex-2, M04
        let file = try scanOne("""
        let a = SwiftUI.Color(red: 1, green: 0, blue: 0) { 0 }
        let b = Color(red: 1, green: 0, blue: 0) { 0 } other: { 1 }
        let c = UIColor(red: 1, green: 0, blue: 0, alpha: 1) { 0 }
        let d = #colorLiteral(red: 1, green: 0, blue: 0, alpha: 1) { 0 }
        let e = Color(red: 1, green: 0, blue: 0)
        """)
        #expect(file.values.map(\.line) == [5])
        #expect(skipLines(file) == [1, 2, 3, 4])
        #expect(file.skipped.allSatisfy { $0.reason.contains("trailing closure") })
    }
}
