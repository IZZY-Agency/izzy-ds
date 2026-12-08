import Foundation
import Testing
import UIKit
import IzzyDSUITestKit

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
