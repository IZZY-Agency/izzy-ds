import Foundation
import Testing
import UIKit
@testable import IzzyDSUITestKit

// test input: 400×400 px grey images drawn here, `red` pixels of them (one row) in red, standing for what each launch
// of one state drew. 160000 pixels: 4 red ones leave 99.9975% equal (a near miss), 100 leave 99.9375% (a far one).
private func drawn(red: Int = 0, at row: Int = 0, side: Int = 400) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
        UIColor(white: 0.5, alpha: 1).setFill()
        context.fill(CGRect(x: 0, y: 0, width: side, height: side))
        UIColor.red.setFill()
        context.fill(CGRect(x: 0, y: row, width: red, height: 1))
    }
}

private let usual = drawn()
private let near = drawn(red: 4)
private let nearToo = drawn(red: 4, at: 9)
private let far = drawn(red: 100)

/// One run of a unit's snapshot: `launches` are the pictures its launches draw, in order.
private struct Run {
    let outcome: SnapshotOutcome
    let relaunches: Int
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
    guard case .image(let first) = try #require(launches.first) else { throw CancellationError() }
    var next = 1
    let outcome = settledSnapshot(
        first, unitIsClean: unitIsClean, reference: path.path, failedImage: failed.path, record: record,
        precision: 1, perceptualPrecision: 0.98
    ) {
        defer { next += 1 }
        return next < launches.count ? launches[next] : .unusable("test input: no launch \(next + 1) was expected")
    }
    return Run(outcome: outcome, relaunches: next - 1, referenceAfter: try? Data(contentsOf: path), failedAfter: try? Data(contentsOf: failed))
}

private func images(_ pictures: UIImage...) -> [LaunchedImage] { pictures.map { .image($0) } }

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
        #expect(issue.message.contains("no full match in 5 launches"))
        #expect(issue.message.contains("the reference may show the less common rendering; record it again"))
        #expect(r.failedAfter == nearToo.pngData(), "the last launch's picture is the one kept")
        #expect(r.referenceAfter == usual.pngData())
    }

    @Test func aFarMissIsNeverLaunchedAgain() throws {
        let r = try run(images(far, usual), reference: usual)
        #expect(r.outcome.issue?.rule == "ios/snapshot-mismatch")
        #expect(r.outcome.issue?.message.contains("no full match in") == false)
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
        let r = try run([.image(near), .unusable("test input: no canvas")], reference: usual)
        #expect(r.outcome.error == "launch 2: test input: no canvas")
        #expect(r.outcome.launches == 2)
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
        let r = try run((0..<5).map { .image(drawn(red: 4, at: $0)) }, reference: nil, record: .missing)
        #expect(r.outcome.snapshot == "skipped" && r.outcome.launches == 5 && r.referenceAfter == nil)
        #expect(r.outcome.error?.contains("no two of 5 launches drew the same picture") == true, "\(r.outcome.error ?? "nil")")
    }

    @Test func aRelaunchWithoutACanvasRecordsNothing() throws {
        let r = try run([.image(usual), .unusable("test input: no canvas")], reference: nil, record: .all)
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
