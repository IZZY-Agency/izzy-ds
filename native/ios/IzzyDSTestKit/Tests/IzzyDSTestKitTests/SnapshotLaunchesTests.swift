import Foundation
import Testing
import UIKit
import XCTest
@testable import IzzyDSUITestKit

// test input: 400×400 px grey images drawn here, `red` pixels of them (one row) in red, standing for what each launch
// of one state drew. 160000 pixels: 4 red ones leave 99.9975% equal (a near miss), 100 leave 99.9375% (a far one).
// `faint` is the row of `wide` pixels a step off the grey: unequal, and under the comparison's perceptual threshold.
private func drawn(red: Int = 0, at row: Int = 0, rows: Int = 1, faint: Int? = nil, wide: Int = 1, side: Int = 400) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
        UIColor(white: 0.5, alpha: 1).setFill()
        context.fill(CGRect(x: 0, y: 0, width: side, height: side))
        UIColor.red.setFill()
        context.fill(CGRect(x: 0, y: row, width: red, height: rows))
        if let faint {
            UIColor(white: 0.504, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: faint, width: wide, height: 1))
        }
    }
}

/// The one bar of the state, in pixels of the picture: its first 44 rows.
private let bar = CGRect(x: 0, y: 0, width: 400, height: 44)
private let usual = drawn()
private let near = drawn(red: 4)
private let nearToo = drawn(red: 4, at: 9)
private let far = drawn(red: 100)

/// One run of a unit's snapshot: `launches` are the pictures its launches draw, in order.
private struct Run {
    let outcome: SnapshotOutcome
    let relaunches: Int
    let referenceBefore: Data?

    let referenceAfter: Data?
    let failedAfter: Data?
}

private func run(
    _ launches: [LaunchedImage], reference: UIImage?, record: SnapshotRecord = .never, unitIsClean: Bool = true
) throws -> Run {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-launches-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let path = dir.appendingPathComponent("ref.png"), failed = dir.appendingPathComponent("failed.png")
    if let reference { try #require(reference.pngData()).write(to: path) }
    guard case .image(let first, let bars) = try #require(launches.first) else { throw CancellationError() }
    var next = 1
    let outcome = settledSnapshot(
        first, bars: bars, unitIsClean: unitIsClean, reference: path.path, failedImage: failed.path, record: record,
        precision: 1, perceptualPrecision: 0.98
    ) {
        defer { next += 1 }
        return next < launches.count ? launches[next] : .unusable("test input: no launch \(next + 1) was expected")
    }
    return Run(outcome: outcome, relaunches: next - 1, referenceBefore: reference?.pngData(), referenceAfter: try? Data(contentsOf: path), failedAfter: try? Data(contentsOf: failed))
}

private func images(_ pictures: UIImage..., bars: [CGRect] = [bar]) -> [LaunchedImage] { pictures.map { .image($0, bars: bars) } }

@Suite struct SnapshotCompareLaunches {
    @Test func aMatchTakesOneLaunch() throws {
        let r = try run(images(usual), reference: usual)
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 1))
        #expect(r.relaunches == 0)
    }

    @Test func aNearMissIsLaunchedAgainUntilAFullMatch() throws {
        let r = try run(images(near, near, usual), reference: usual)
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 3))
        #expect(r.relaunches == 2)
        #expect(r.failedAfter == nil, "the near misses leave no actual image behind")
        #expect(r.referenceAfter == usual.pngData())
    }

    @Test func fiveNearMissesFail() throws {
        let r = try run(images(near, near, nearToo, near, nearToo, usual), reference: usual)
        #expect(r.outcome.snapshot == "compared" && r.outcome.launches == 5 && r.relaunches == 4)
        let issue = try #require(r.outcome.issue)
        #expect(issue.rule == "ios/snapshot-mismatch")
        #expect(issue.message.contains("no match in 5 launches"))
        #expect(issue.message.contains("the reference may show the less common rendering; record it again"))
        #expect(r.failedAfter == nearToo.pngData(), "the last launch's picture is the one kept")
        #expect(r.referenceAfter == usual.pngData())
    }

    @Test func aFarMissIsNeverLaunchedAgain() throws {
        let r = try run(images(far, usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.issue?.message.contains("no match in") == false)
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
        #expect(r.failedAfter == far.pngData())
    }

    /// Another size, a missing reference: a mismatch that says nothing about near.
    @Test func whatIsNoNearMissIsNotLaunchedAgain() throws {
        let size = try run(images(drawn(side: 200), usual), reference: usual)
        #expect(size.outcome.issue?.rule == "ios/snapshot-mismatch" && size.relaunches == 0)
        let missing = try run(images(usual, usual), reference: nil)
        #expect(missing.outcome.issue?.rule == "ios/snapshot-missing" && missing.relaunches == 0 && missing.outcome.launches == 1)
    }

    /// The bound is 0.01% of the pixels, as the comparison counts them: 16 of these 160000.
    @Test func theNearMissBoundIsOneInTenThousand() throws {
        let within = try run(images(drawn(red: 15), usual), reference: usual)
        #expect(within.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 2))
        let beyond = try run(images(drawn(red: 17), usual), reference: usual)
        #expect(beyond.outcome.issue?.rule == "ios/snapshot-mismatch" && beyond.relaunches == 0)
    }

    /// The comparison's own threshold decides every launch alike: a colour change under it matches at once, however many
    /// pixels it covers, and never asks for a further launch.
    @Test func aColourChangeUnderTheThresholdMatchesAtOnce() throws {
        let slight = drawn(faint: 20, wide: 400)
        #expect(!differOnly(inside: [CGRect(x: 0, y: 0, width: 400, height: 1)], slight, usual), "test input: the pictures are unequal")
        let r = try run(images(slight, usual), reference: usual)
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 1))
        #expect(r.relaunches == 0)
    }

    @Test func aFarMissAfterANearOneFailsAtOnce() throws {
        let r = try run(images(near, far, usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 2 && r.relaunches == 1)
        #expect(r.outcome.issue?.message.contains("less common rendering") == false)
        #expect(r.failedAfter == far.pngData())
    }

    /// An audit finding is never retried away: with one in the unit, a near miss fails on the first launch.
    @Test func aUnitWithAnotherFindingIsNotLaunchedAgain() throws {
        let r = try run(images(near, usual), reference: usual, unitIsClean: false)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    @Test func aRelaunchWithoutACanvasIsAnError() throws {
        let r = try run([.image(near, bars: [bar]), .unusable("test input: no canvas")], reference: usual)
        #expect(r.outcome.error == "launch 2: test input: no canvas")
        #expect(r.outcome.launches == 2)
    }
}

// The reason for a further launch is the glass of a bar's item, so only a difference that lies wholly inside a bar gets one.
@Suite struct NearMissesInsideABar {
    @Test func onePixelInsideABarIsLaunchedAgain() throws {
        let r = try run(images(drawn(red: 1, at: 43), usual), reference: usual)
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 2))
    }

    @Test func onePixelOutsideEveryBarFailsAtOnce() throws {
        let r = try run(images(drawn(red: 1, at: 200), usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    @Test func aDifferenceAcrossTheBarsEdgeFailsAtOnce() throws {
        let r = try run(images(drawn(red: 1, at: 43, rows: 2), usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    /// Unequal is unequal: a pixel too close for the comparison to count still says that the difference is not the bar's.
    @Test func aFaintPixelOutsideTheBarFailsAtOnce() throws {
        #expect(try run(images(drawn(faint: 200)), reference: usual).outcome.issue == nil, "the comparison itself does not count it")
        let r = try run(images(drawn(red: 4, faint: 200), usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    @Test func withNoBarReadANearMissFailsAtOnce() throws {
        let r = try run(images(near, usual, bars: []), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    /// Each picture is judged with the bars its own launch showed.
    @Test func aLaterLaunchIsJudgedByItsOwnBars() throws {
        let r = try run([.image(near, bars: [bar]), .image(near, bars: []), .image(usual, bars: [bar])], reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 2 && r.relaunches == 1)
    }
}

@Suite struct BarFramesInThePicture {
    private func node(_ type: XCUIElement.ElementType, _ frame: CGRect, id: String = "", window: Int? = 0) -> ElementInfo {
        ElementInfo(elementType: type, identifier: id, label: "", frame: frame, inSystemControl: false, window: window)
    }
    private let canvas = "izzy-ds.canvas|test-input"
    private let size = CGSize(width: 1200, height: 2400)

    /// Points of the screen become pixels of the canvas's own picture; the bar types are the ones the audit rule reads.
    @Test func everyBarIsGivenInPixelsOfTheCanvas() {
        let infos = [
            node(.other, CGRect(x: 10, y: 20, width: 400, height: 800), id: canvas),
            node(.navigationBar, CGRect(x: 10, y: 62, width: 400, height: 44)),
            node(.button, CGRect(x: 300, y: 66, width: 100, height: 36)),
            node(.toolbar, CGRect(x: 10, y: 700, width: 400, height: 50)),
            node(.tabBar, CGRect(x: 10, y: 750, width: 400, height: 70)),
        ]
        #expect(barFrames(in: infos, canvas: canvas, pixels: size, scale: 3) == [
            CGRect(x: 0, y: 126, width: 1200, height: 132), CGRect(x: 0, y: 2040, width: 1200, height: 150), CGRect(x: 0, y: 2190, width: 1200, height: 210),
        ])
    }

    /// SwiftUI gives each `NavigationStack` an empty toolbar as large as the screen (iOS 27.0): everything lies inside
    /// it, so it says nothing about where a difference is.
    @Test func aBarThatCoversTheWholeCanvasIsNotCounted() {
        let infos = [
            node(.other, CGRect(x: 0, y: 0, width: 400, height: 800), id: canvas),
            node(.navigationBar, CGRect(x: 0, y: 62, width: 400, height: 106)),
            node(.toolbar, CGRect(x: 0, y: 0, width: 400, height: 800)),
            node(.toolbar, CGRect(x: -10, y: -10, width: 420, height: 820)),
        ]
        #expect(barFrames(in: infos, canvas: canvas, pixels: size, scale: 3) == [CGRect(x: 0, y: 186, width: 1200, height: 318)])
    }

    /// So a stray pixel on a screen whose only bar is that toolbar fails on the first launch.
    @Test func aStrayPixelUnderAFullScreenToolbarFailsAtOnce() throws {
        let screen = CGRect(x: 0, y: 0, width: 400, height: 400)
        let bars = barFrames(in: [node(.other, screen, id: canvas), node(.toolbar, screen)], canvas: canvas, pixels: screen.size, scale: 1)
        let r = try run(images(drawn(red: 1, at: 200), usual, bars: bars), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    /// Fails closed: with no one canvas, or a picture that is not the canvas's size, no position can be told.
    @Test func withoutACanvasOfThePicturesSizeThereAreNone() {
        let bar = node(.navigationBar, CGRect(x: 0, y: 62, width: 400, height: 44))
        let shown = node(.other, CGRect(x: 0, y: 0, width: 400, height: 800), id: canvas)
        #expect(barFrames(in: [bar], canvas: canvas, pixels: size, scale: 3).isEmpty)
        #expect(barFrames(in: [shown, shown, bar], canvas: canvas, pixels: size, scale: 3).isEmpty)
        #expect(barFrames(in: [shown, bar], canvas: canvas, pixels: CGSize(width: 1200, height: 2000), scale: 3).isEmpty)
        #expect(barFrames(in: [shown, bar], canvas: canvas, pixels: size, scale: 3).count == 1)
    }

    /// A bar of another window (an alert's, a keyboard's) says nothing about the canvas's picture, and neither does one
    /// when the canvas's window is not known.
    @Test func onlyBarsOfTheCanvasesOwnWindowCount() {
        let bar = CGRect(x: 0, y: 62, width: 400, height: 44), screen = CGRect(x: 0, y: 0, width: 400, height: 800)
        let own = node(.navigationBar, bar, window: 1), other = node(.toolbar, bar.offsetBy(dx: 0, dy: 600), window: 0)
        #expect(barFrames(in: [other, node(.other, screen, id: canvas, window: 1), own], canvas: canvas, pixels: size, scale: 3)
            == [CGRect(x: 0, y: 186, width: 1200, height: 132)])
        #expect(barFrames(in: [node(.other, screen, id: canvas, window: nil), node(.toolbar, bar, window: nil)], canvas: canvas, pixels: size, scale: 3).isEmpty)
    }
}

// test input: a made-up tree of one canvas and one bar, read before and after each capture of a drawn picture.
@Suite @MainActor struct BarsOnBothSidesOfTheCapture {
    private struct Unreadable: Error {}
    private typealias Tree = [ElementInfo]
    private let canvas = "izzy-ds.canvas|test-input"
    private static let whole = CGRect(x: 0, y: 0, width: 400, height: 400)
    private static let bar = CGRect(x: 0, y: 0, width: 400, height: 40)

    private func tree(canvas frame: CGRect = whole, bars: [CGRect] = [bar]) -> Tree {
        [ElementInfo(elementType: .other, identifier: canvas, label: "", frame: frame, inSystemControl: false, window: 0)]
            + bars.map { ElementInfo(elementType: .navigationBar, identifier: "", label: "", frame: $0, inSystemControl: false, window: 0) }
    }

    /// A picture one pixel off inside the bar, then on a further launch the reference's own; `after` is what the read
    /// after the first capture gives (`nil` throws).
    private func compared(before: Tree, after: Tree?) throws -> Run {
        var pictures = [drawn(red: 1, at: 10), usual], captures = 0, reads = 0
        let image = {
            canvasPicture(of: canvas) { true } tree: {
                reads += 1
                #expect(captures == reads / 2, "a read on each side of the capture")
                guard reads == 2 else { return before }
                guard let after else { throw Unreadable() }
                return after
            } capture: {
                captures += 1
                return pictures.removeFirst()
            }
        }
        return try run([image(), image()], reference: usual)
    }

    @Test func unchangedGeometryAllowsARelaunch() throws {
        let r = try compared(before: tree(), after: tree())
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 2))
        #expect(r.relaunches == 1)
    }

    @Test func geometryThatChangesDuringTheCaptureAllowsNone() throws {
        let sheet = CGRect(x: 0, y: 300, width: 400, height: 40)
        for after in [tree(bars: []), tree(bars: [sheet]), tree(bars: [Self.bar, Self.whole]), tree(canvas: Self.whole.offsetBy(dx: 0, dy: 1)), []] {
            let r = try compared(before: tree(), after: after)
            #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch", "\(after)")
            #expect(r.outcome.launches == 1 && r.relaunches == 0, "\(after)")
        }
    }

    @Test func aReadThatThrowsAfterTheCaptureAllowsNone() throws {
        let r = try compared(before: tree(), after: nil)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.launches == 1 && r.relaunches == 0)
    }

    /// Before the capture an unreadable tree shows no canvas, so no picture is taken.
    @Test func aReadThatThrowsBeforeTheCaptureTakesNoPicture() {
        let r = canvasPicture(of: canvas) { true } tree: { throw Unreadable() } capture: { Issue.record("captured"); return usual }
        guard case .unusable(let detail) = r else { Issue.record("a picture was given"); return }
        #expect(detail == "gallery canvas not usable before the screenshot: the canvas changed to none")
    }
}

@Suite struct SnapshotRecordLaunches {
    @Test(arguments: [SnapshotRecord.all, .missing])
    func twoAgreeingLaunchesAreWritten(_ record: SnapshotRecord) throws {
        let r = try run(images(usual, usual), reference: nil, record: record)
        #expect(r.outcome == SnapshotOutcome(snapshot: "recorded", issue: nil, launches: 2))
        #expect(r.relaunches == 1 && r.referenceAfter == usual.pngData())
    }

    @Test func aHairApartTheMostCommonOfFiveIsWritten() throws {
        let r = try run(images(near, usual, usual, near, usual), reference: near, record: .all)
        #expect(r.outcome == SnapshotOutcome(snapshot: "recorded", issue: nil, launches: 5))
        #expect(r.relaunches == 4 && r.referenceAfter == usual.pngData())
    }

    @Test func aTieIsTheOneSeenFirst() throws {
        let r = try run(images(near, usual, nearToo, usual, near), reference: nil, record: .all)
        #expect(r.outcome.snapshot == "recorded" && r.referenceAfter == near.pngData())
    }

    @Test func launchesFurtherApartRecordNothing() throws {
        for pictures in [images(usual, far), images(usual, near, far)] {
            let r = try run(pictures, reference: near, record: .all)
            let last = pictures.count
            #expect(r.outcome.snapshot == "skipped" && r.outcome.issue == nil && r.outcome.launches == last)
            #expect(r.outcome.error?.contains("launches 1 and \(last) drew different screens") == true, "\(r.outcome.error ?? "nil")")
            #expect(r.referenceAfter == near.pngData(), "the reference is left as it was")
        }
    }

    @Test func fiveDifferentPicturesRecordNothing() throws {
        let r = try run((0..<5).map { .image(drawn(red: 4, at: $0), bars: [bar]) }, reference: nil, record: .missing)
        #expect(r.outcome.snapshot == "skipped" && r.outcome.launches == 5 && r.referenceAfter == nil)
        #expect(r.outcome.error?.contains("no two of 5 launches drew the same picture") == true, "\(r.outcome.error ?? "nil")")
    }

    /// Recording over an old reference that does not settle leaves it as it was.
    @Test func fiveDifferentPicturesLeaveAnOldReferenceAlone() throws {
        let r = try run((0..<5).map { .image(drawn(red: 4, at: $0), bars: [bar]) }, reference: usual, record: .all)
        #expect(r.outcome.snapshot == "skipped" && r.outcome.launches == 5)
        #expect(r.outcome.error?.contains("no two of 5 launches drew the same picture") == true, "\(r.outcome.error ?? "nil")")
        #expect(r.referenceAfter == r.referenceBefore && r.referenceAfter != nil)
    }

    @Test func aRelaunchWithoutACanvasRecordsNothing() throws {
        let r = try run([.image(usual, bars: [bar]), .unusable("test input: no canvas")], reference: nil, record: .all)
        #expect(r.outcome.snapshot == "skipped" && r.outcome.error == "launch 2: test input: no canvas" && r.referenceAfter == nil)
    }

    /// `missing` with a reference there compares, as before.
    @Test func missingWithAReferenceCompares() throws {
        let r = try run(images(usual), reference: usual, record: .missing)
        #expect(r.outcome == SnapshotOutcome(snapshot: "compared", issue: nil, launches: 1))
    }

    /// A finding in the unit does not stop a recording: it is reported beside it, as before.
    @Test func aUnitWithAFindingIsRecorded() throws {
        let r = try run(images(usual, usual), reference: nil, record: .all, unitIsClean: false)
        #expect(r.outcome.snapshot == "recorded" && r.outcome.launches == 2)
    }
}
