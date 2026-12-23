import Foundation
import Testing
import UIKit
@testable import IzzyDSUITestKit

// test input: solid 4×4 px images drawn here, and files in a fresh temporary directory.
private func solid(_ color: UIColor) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4), format: format).image { context in
        color.setFill()
        context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
    }
}

private enum Reference: CaseIterable {
    case none, matching, differing, undecodable
}

private struct Row {
    let record: String
    let reference: Reference
    let snapshot: String
    let rule: String?
    /// What the reference file holds afterwards: the actual image, the original bytes, or nothing.
    let referenceAfter: String
    let actualKept: Bool
}

@Suite struct SnapshotRecordModes {
    // Every mode the plan accepts × every reference state. `failed` is not a plan mode: validation rejects it.
    private let table: [Row] = [
        Row(record: "all", reference: .none, snapshot: "recorded", rule: nil, referenceAfter: "actual", actualKept: false),
        Row(record: "all", reference: .matching, snapshot: "recorded", rule: nil, referenceAfter: "actual", actualKept: false),
        Row(record: "all", reference: .differing, snapshot: "recorded", rule: nil, referenceAfter: "actual", actualKept: false),
        Row(record: "all", reference: .undecodable, snapshot: "recorded", rule: nil, referenceAfter: "actual", actualKept: false),
        Row(record: "missing", reference: .none, snapshot: "recorded", rule: nil, referenceAfter: "actual", actualKept: false),
        Row(record: "missing", reference: .matching, snapshot: "compared", rule: nil, referenceAfter: "original", actualKept: false),
        Row(record: "missing", reference: .differing, snapshot: "compared", rule: "ios/snapshot-mismatch", referenceAfter: "original", actualKept: true),
        Row(record: "missing", reference: .undecodable, snapshot: "compared", rule: "ios/snapshot-mismatch", referenceAfter: "original", actualKept: true),
        Row(record: "never", reference: .none, snapshot: "compared", rule: "ios/snapshot-missing", referenceAfter: "none", actualKept: true),
        Row(record: "never", reference: .matching, snapshot: "compared", rule: nil, referenceAfter: "original", actualKept: false),
        Row(record: "never", reference: .differing, snapshot: "compared", rule: "ios/snapshot-mismatch", referenceAfter: "original", actualKept: true),
        Row(record: "never", reference: .undecodable, snapshot: "compared", rule: "ios/snapshot-mismatch", referenceAfter: "original", actualKept: true),
    ]

    @Test func everyModeAgainstEveryReference() throws {
        #expect(recordMode("failed") == nil)
        let actual = solid(.red)
        for row in table {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-snap-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: dir) }
            let reference = dir.appendingPathComponent("snapshots/Button/default.izzy,light,ltr,default,en.png")
            let failed = dir.appendingPathComponent("run/failed-snapshots/Button/default.izzy,light,ltr,default,en.png")
            try FileManager.default.createDirectory(at: reference.deletingLastPathComponent(), withIntermediateDirectories: true)
            let original: Data?
            switch row.reference {
            case .none: original = nil
            case .matching: original = actual.pngData()
            case .differing: original = solid(.blue).pngData()
            case .undecodable: original = Data() // a zero-byte reference (T11)
            }
            if let original { try original.write(to: reference) }

            let outcome = compareSnapshot(
                actual,
                reference: reference.path,
                failedImage: failed.path,
                record: try #require(recordMode(row.record)),
                precision: 1,
                perceptualPrecision: 0.98
            )
            let label = "\(row.record) × \(row.reference)"
            #expect(outcome.snapshot == row.snapshot, "\(label)")
            #expect(outcome.issue?.rule == row.rule, "\(label)")
            if let issue = outcome.issue {
                #expect(issue.element == "snapshot", "\(label)")
                #expect(issue.message.contains(failed.path), "\(label): the message names the kept actual image")
            }
            let after = try? Data(contentsOf: reference)
            switch row.referenceAfter {
            case "actual": #expect(after == actual.pngData(), "\(label)")
            case "original": #expect(after == original, "\(label)")
            default: #expect(after == nil, "\(label)")
            }
            #expect(FileManager.default.fileExists(atPath: failed.path) == row.actualKept, "\(label)")
            if row.actualKept { #expect((try? Data(contentsOf: failed)) == actual.pngData(), "\(label)") }
        }
    }

    /// test input: `Fixtures/test-input-reference-{indexed,greyscale}.png`, a recorded 1206×2622 reference run
    /// through an image optimiser (oxipng, ImageMagick): 8 bits a pixel, not 32. The actual image is that
    /// screen with a red square drawn on it.
    @Test(arguments: ["test-input-reference-indexed", "test-input-reference-greyscale"])
    func anOptimisedReferenceThatDiffersIsAMismatchAndTheNextUnitRuns(_ name: String) throws {
        let fixture = try #require(Bundle.module.url(forResource: name, withExtension: "png", subdirectory: "Fixtures"))
        let screen = try #require(UIImage(data: try Data(contentsOf: fixture)))
        #expect(try #require(screen.cgImage).bitsPerPixel == 8)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let actual = UIGraphicsImageRenderer(size: screen.size, format: format).image { context in
            screen.draw(at: .zero)
            UIColor.red.setFill()
            context.fill(CGRect(x: 100, y: 100, width: 300, height: 300))
        }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-snap-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let failed = dir.appendingPathComponent("failed.png")
        let outcome = compareSnapshot(actual, reference: fixture.path, failedImage: failed.path, record: .never, precision: 1, perceptualPrecision: 0.98)
        #expect(outcome.issue?.rule == "ios/snapshot-mismatch")
        let next = compareSnapshot(screen, reference: fixture.path, failedImage: failed.path, record: .never, precision: 1, perceptualPrecision: 0.98)
        #expect(next.snapshot == "compared" && next.issue == nil)
    }

    /// The library's generator can read what the kit hands it, whatever the file's own pixel format
    /// (test input: the optimised references above; their raw data holds 1 byte a pixel).
    @Test(arguments: ["test-input-reference-indexed", "test-input-reference-greyscale"])
    func anOptimisedImageIsRedrawnAsPackedRGBA(_ name: String) throws {
        let fixture = try #require(Bundle.module.url(forResource: name, withExtension: "png", subdirectory: "Fixtures"))
        let raw = try #require(UIImage(data: try Data(contentsOf: fixture))?.cgImage)
        #expect(CFDataGetLength(try #require(raw.dataProvider?.data)) < raw.width * raw.height * 4)
        let packed = try #require(packedRGBA(raw, scale: 3))
        let pixels = try #require(packed.cgImage)
        #expect((pixels.width, pixels.height, pixels.bitsPerPixel) == (raw.width, raw.height, 32))
        #expect(CFDataGetLength(try #require(pixels.dataProvider?.data)) == raw.width * raw.height * 4)
        #expect(differenceGeneratorCanRead(packed, packed))
        #expect(!differenceGeneratorCanRead(UIImage(cgImage: raw), packed))
    }

    /// test input: 100×100 px grey images, `patch` of them (from the top) in another colour.
    private func grey(_ white: CGFloat, patch: Int = 0, patchColor: UIColor = .red) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 100, height: 100), format: format).image { context in
            UIColor(white: white, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
            patchColor.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 100, height: patch))
        }
    }

    private func matches(_ actual: UIImage, _ reference: UIImage, precision: Float, perceptual: Float) throws -> Bool {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-snap-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let path = dir.appendingPathComponent("ref.png")
        try #require(reference.pngData()).write(to: path)
        let outcome = compareSnapshot(actual, reference: path.path, failedImage: dir.appendingPathComponent("failed.png").path, record: .never, precision: precision, perceptualPrecision: perceptual)
        return outcome.issue == nil
    }

    /// `precision` is the share of pixels that must match: 1% of them differ here.
    @Test func precisionDecidesHowManyPixelsMayDiffer() throws {
        let reference = grey(0.5)
        let actual = grey(0.5, patch: 1)
        for perceptual: Float in [0.98, 1] {
            #expect(try !matches(actual, reference, precision: 1, perceptual: perceptual), "perceptual \(perceptual)")
            #expect(try matches(actual, reference, precision: 0.98, perceptual: perceptual), "perceptual \(perceptual)")
        }
    }

    /// `perceptualPrecision` is how close a pixel's colour must be: every pixel differs a little here
    /// (grey 128 against 140, a Lab ΔE of about 5).
    @Test func perceptualPrecisionDecidesHowCloseAColourMustBe() throws {
        let reference = grey(128.0 / 255)
        let actual = grey(140.0 / 255)
        #expect(try !matches(actual, reference, precision: 1, perceptual: 0.98))
        #expect(try matches(actual, reference, precision: 1, perceptual: 0.9))
        #expect(try !matches(actual, reference, precision: 1, perceptual: 1))
    }

    /// A reference of another size is a mismatch, whatever the precisions.
    @Test func aReferenceOfAnotherSizeIsAMismatch() throws {
        #expect(try !matches(grey(0.5), solid(.red), precision: 0, perceptual: 0))
    }

    // test input: a temporary directory with one unwritable or unreadable place in it.

    @Test func aReferenceThatCannotBeWrittenIsAnErrorAndTheNextUnitRuns() throws {
        try inScratch { dir in
            let locked = try directory(dir, "locked", permissions: 0o555)
            let reference = locked.appendingPathComponent("ref.png").path
            for record in [SnapshotRecord.all, .missing] {
                let outcome = compare(solid(.red), reference, dir.appendingPathComponent("failed.png").path, record)
                #expect(outcome.snapshot == "skipped" && outcome.issue == nil, "\(record)")
                #expect(outcome.error?.hasPrefix("reference \(reference) could not be recorded: ") == true, "\(record): \(outcome.error ?? "nil")")
            }
            let next = compare(solid(.red), dir.appendingPathComponent("next.png").path, dir.appendingPathComponent("failed.png").path, .all)
            #expect(next == SnapshotOutcome(snapshot: "recorded", issue: nil))
        }
    }

    /// A directory where the reference file should be: it is there, and it cannot be read.
    @Test func aReferenceThatCannotBeReadIsAnError() throws {
        try inScratch { dir in
            let reference = try directory(dir, "ref.png", permissions: 0o755)
            for record in [SnapshotRecord.never, .missing] {
                let outcome = compare(solid(.red), reference.path, dir.appendingPathComponent("failed.png").path, record)
                #expect(outcome.snapshot == "skipped" && outcome.issue == nil, "\(record): \(outcome)")
                #expect(outcome.error?.hasPrefix("reference \(reference.path) could not be read: ") == true, "\(record): \(outcome.error ?? "nil")")
                #expect(outcome.error?.hasSuffix("(Is a directory)") == true, "the system's reason: \(outcome.error ?? "nil")")
            }
        }
    }

    @Test func anActualImageThatCannotBeSavedIsAnError() throws {
        try inScratch { dir in
            let failed = try directory(dir, "locked", permissions: 0o555).appendingPathComponent("failed.png").path
            let reference = dir.appendingPathComponent("ref.png")
            // No reference: nothing was compared.
            let missing = compare(solid(.red), reference.path, failed, .never)
            #expect(missing.snapshot == "skipped" && missing.issue?.rule == "ios/snapshot-missing", "\(missing)")
            #expect(missing.error?.hasPrefix("the actual image could not be saved at \(failed): ") == true, "\(missing.error ?? "nil")")
            // A differing one: it was compared.
            try #require(solid(.blue).pngData()).write(to: reference)
            let differing = compare(solid(.red), reference.path, failed, .never)
            #expect(differing.snapshot == "compared" && differing.issue?.rule == "ios/snapshot-mismatch", "\(differing)")
            #expect(differing.error?.hasPrefix("the actual image could not be saved at \(failed): ") == true, "\(differing.error ?? "nil")")
        }
    }

    @Test func aStaleActualImageThatCannotBeRemovedIsSaid() throws {
        try inScratch { dir in
            let locked = try directory(dir, "locked", permissions: 0o755)
            let failed = locked.appendingPathComponent("failed.png")
            try Data("test input: an older run".utf8).write(to: failed)
            try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: locked.path)
            let reference = dir.appendingPathComponent("ref.png")
            try #require(solid(.red).pngData()).write(to: reference)
            let outcome = compare(solid(.red), reference.path, failed.path, .never)
            #expect(outcome.snapshot == "compared" && outcome.issue == nil, "\(outcome)")
            #expect(outcome.error?.hasPrefix("an older actual image at \(failed.path) could not be removed: ") == true, "\(outcome.error ?? "nil")")
        }
    }

    @Test func anIOFailureMakesTheUnitAnErrorThatKeepsItsAuditIssues() {
        let audit = IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input", element: "test input")
        let report = unitReport(id: "u", audits: ["contrast"], issues: [audit],
                                snapshot: SnapshotOutcome(snapshot: "skipped", issue: nil, error: "test input: reference could not be recorded"))
        #expect(report == UnitReport(id: "u", status: "error", detail: "test input: reference could not be recorded",
                                     audits: ["contrast"], issues: [audit], snapshot: "skipped", launches: 1))
        let clean = unitReport(id: "u", audits: ["contrast"], issues: [], snapshot: SnapshotOutcome(snapshot: "compared", issue: nil))
        #expect(clean.status == "ran" && clean.detail == nil && clean.snapshot == "compared" && clean.launches == 1)
        let third = unitReport(id: "u", audits: ["contrast"], issues: [], snapshot: SnapshotOutcome(snapshot: "compared", issue: nil, launches: 3))
        #expect(third.launches == 3)
        #expect(unitReport(id: "u", audits: [], issues: [], snapshot: nil).snapshot == "skipped")
        #expect(clean.notes.isEmpty)
        #expect(unitReport(id: "u", audits: [], issues: [], notes: ["test input: a note"], snapshot: nil).notes == ["test input: a note"])
    }

    @Test func recordingCreatesTheReferenceFolder() throws {
        try inScratch { dir in
            let reference = dir.appendingPathComponent("not/yet/there/ref.png")
            let outcome = compare(solid(.red), reference.path, dir.appendingPathComponent("failed.png").path, .missing)
            #expect(outcome == SnapshotOutcome(snapshot: "recorded", issue: nil))
            #expect((try? Data(contentsOf: reference)) == solid(.red).pngData())
        }
    }

    @Test func aCleanComparisonRemovesAStaleActualImage() throws {
        try inScratch { dir in
            let reference = dir.appendingPathComponent("ref.png")
            try #require(solid(.red).pngData()).write(to: reference)
            let failed = dir.appendingPathComponent("failed.png")
            try Data("test input: an older run".utf8).write(to: failed)
            #expect(compare(solid(.red), reference.path, failed.path, .never).issue == nil)
            #expect(!FileManager.default.fileExists(atPath: failed.path))
        }
    }

    /// `all` replaces the file (a new inode), never writes into it.
    @Test func recordingReplacesAnExistingReferenceAtomically() throws {
        try inScratch { dir in
            let reference = dir.appendingPathComponent("ref.png")
            try #require(solid(.blue).pngData()).write(to: reference)
            func inode() throws -> Int { try #require(FileManager.default.attributesOfItem(atPath: reference.path)[.systemFileNumber] as? Int) }
            let before = try inode()
            #expect(compare(solid(.red), reference.path, dir.appendingPathComponent("failed.png").path, .all).snapshot == "recorded")
            #expect(try inode() != before)
            #expect((try? Data(contentsOf: reference)) == solid(.red).pngData())
        }
    }

    private func compare(_ image: UIImage, _ reference: String, _ failed: String, _ record: SnapshotRecord) -> SnapshotOutcome {
        compareSnapshot(image, reference: reference, failedImage: failed, record: record, precision: 1, perceptualPrecision: 0.98)
    }

    private func directory(_ parent: URL, _ name: String, permissions: Int) throws -> URL {
        let url = parent.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: permissions])
        return url
    }

    /// A fresh temporary directory, removed afterwards (its locked folders unlocked first).
    private func inScratch(_ body: (URL) throws -> Void) throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-snap-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.appendingPathComponent("locked").path)
            try? FileManager.default.removeItem(at: dir)
        }
        try body(dir)
    }

    @Test func anUndecodableReferenceSaysSo() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-snap-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let reference = dir.appendingPathComponent("ref.png")
        try Data().write(to: reference)
        let failed = dir.appendingPathComponent("failed.png")
        let outcome = compareSnapshot(solid(.red), reference: reference.path, failedImage: failed.path, record: .never, precision: 1, perceptualPrecision: 0.98)
        #expect(outcome.issue?.message == "reference \(reference.path) is not a decodable image (0 bytes); the actual image is \(failed.path)")
    }
}
