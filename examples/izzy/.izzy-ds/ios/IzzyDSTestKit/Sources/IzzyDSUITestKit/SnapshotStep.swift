import SnapshotTesting
import UIKit
import XCTest

/// The plan's `snapshot.record`.
public enum SnapshotRecord: String, Sendable {
    /// Compare only; a missing reference is an `ios/snapshot-missing` issue.
    case never
    /// Record a missing reference, compare an existing one.
    case missing
    /// Record every reference, replacing what is there.
    case all
}

/// The plan's `record` value; nil for anything else (`failed` included: the plan has no such mode).
public func recordMode(_ value: String) -> SnapshotRecord? {
    SnapshotRecord(rawValue: value)
}

public struct SnapshotOutcome: Equatable, Sendable {
    /// `compared` or `recorded` when that happened, else `skipped`.
    public let snapshot: String
    public let issue: Issue?
    /// A file that could not be read, written or removed, with its path and the system's reason. It makes the
    /// unit `error`: an I/O failure is not a verdict about the screen.
    public let error: String?
    /// The launches it took, the unit's first included.
    public let launches: Int
    /// A mismatch in which all but a hair of the pixels match (`nearMissPrecision`) and every unequal pixel lies inside a
    /// system bar, where iOS chooses a rendering once per launch. It is a mismatch all the same:
    /// this only says that another launch is worth a try.
    let nearMiss: Bool

    init(snapshot: String, issue: Issue?, error: String? = nil, launches: Int = 1, nearMiss: Bool = false) {
        self.snapshot = snapshot
        self.issue = issue
        self.error = error
        self.launches = launches
        self.nearMiss = nearMiss
    }
}

/// The unit's report once its audit ran: `error` when the snapshot step hit an I/O failure, keeping every issue.
func unitReport(id: String, audits: [String], issues: [Issue], notes: [String] = [], snapshot outcome: SnapshotOutcome?) -> UnitReport {
    UnitReport(id: id, status: outcome?.error == nil ? "ran" : "error", detail: outcome?.error, audits: audits,
               issues: issues + [outcome?.issue].compactMap { $0 }, snapshot: outcome?.snapshot ?? "skipped", launches: outcome?.launches ?? 1, notes: notes)
}

/// Compares `image` with the reference at `reference`, or records it, as `record` says. The comparison is
/// swift-snapshot-testing's image diffing (pinned 1.19.7) on both images redrawn as packed 8-bit RGBA; the kit
/// owns the path and the modes.
///
/// - `bars` are the system bars' frames in `image`, in its pixels; they only decide `nearMiss`, never the comparison.
/// - The reference is written only when recording: `all`, or `missing` with no file there.
/// - On every issue the actual image is written to `failedImage`, which the issue's message names;
///   an older file there is removed first, so it always belongs to this run.
/// - A reference that does not decode as an image is an `ios/snapshot-mismatch` issue, checked before the
///   library's decoder (which force-unwraps), so the units after it still run.
/// - A file that cannot be read, written or removed is the outcome's `error`, with the path and the reason.
public func compareSnapshot(
    _ image: UIImage,
    bars: [CGRect] = [],
    reference: String,
    failedImage: String,
    record: SnapshotRecord,
    precision: Float,
    perceptualPrecision: Float
) -> SnapshotOutcome {
    let diffing = Diffing<UIImage>.image(precision: precision, perceptualPrecision: perceptualPrecision, scale: image.scale)
    let fileManager = FileManager.default
    let actual = diffing.toData(image)
    var failures: [String] = []
    do {
        try fileManager.removeItem(atPath: failedImage)
    } catch CocoaError.fileNoSuchFile {
        // Nothing left from an earlier run.
    } catch {
        failures.append("an older actual image at \(failedImage) could not be removed: \(systemReason(error))")
    }

    func done(_ snapshot: String, _ issue: Issue? = nil) -> SnapshotOutcome {
        SnapshotOutcome(snapshot: snapshot, issue: issue, error: failures.isEmpty ? nil : failures.joined(separator: "; "))
    }
    func write(_ path: String) throws {
        let url = URL(fileURLWithPath: path)
        try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try actual.write(to: url, options: .atomic)
    }
    func issue(_ snapshot: String, _ rule: String, _ text: String) -> SnapshotOutcome {
        let kept: String
        do {
            try write(failedImage)
            kept = "the actual image is \(failedImage)"
        } catch {
            kept = "the actual image could not be kept"
            failures.append("the actual image could not be saved at \(failedImage): \(systemReason(error))")
        }
        // With nothing saved and nothing compared, the unit did no snapshot work.
        let happened = snapshot == "compared" || failures.isEmpty
        return done(happened ? "compared" : "skipped", Issue(rule: rule, message: "\(text); \(kept)", element: "snapshot"))
    }
    func recorded() -> SnapshotOutcome {
        do {
            try write(reference)
            return done("recorded")
        } catch {
            failures.append("reference \(reference) could not be recorded: \(systemReason(error))")
            return done("skipped")
        }
    }

    if record == .all { return recorded() }
    let data: Data
    do {
        data = try Data(contentsOf: URL(fileURLWithPath: reference))
    } catch CocoaError.fileReadNoSuchFile {
        return record == .missing ? recorded() : issue("skipped", "ios/snapshot-missing", "no reference at \(reference), and recording is off")
    } catch {
        failures.append("reference \(reference) could not be read: \(systemReason(error))")
        return done("skipped")
    }
    guard let decoded = UIImage(data: data, scale: image.scale), let old = decoded.cgImage else {
        return issue("compared", "ios/snapshot-mismatch", "reference \(reference) is not a decodable image (\(data.count) bytes)")
    }
    func mismatch(_ failure: String, nearMiss: Bool = false) -> SnapshotOutcome {
        let missed = issue("compared", "ios/snapshot-mismatch", "snapshot does not match reference \(reference): \(failure)")
        return SnapshotOutcome(snapshot: missed.snapshot, issue: missed.issue, error: missed.error, nearMiss: nearMiss)
    }
    guard let new = image.cgImage, old.width == new.width, old.height == new.height else {
        return mismatch("Newly-taken snapshot@\(image.size) does not match reference@\(decoded.size).")
    }
    // The library's difference-image generator reads raw bytes as packed 4-byte pixels, so an optimised
    // (greyscale or indexed) reference would be read out of bounds: both images are redrawn first.
    guard let packedOld = packedRGBA(old, scale: image.scale), let packedNew = packedRGBA(new, scale: image.scale),
          differenceGeneratorCanRead(packedOld, packedNew) else {
        failures.append("reference \(reference) and the screenshot could not be redrawn as 8-bit RGBA to compare them")
        return done("skipped")
    }
    guard let (failure, _) = diffing.diffV2(packedOld, packedNew) else { return done("compared") }
    return mismatch(failure.trimmingCharacters(in: .whitespacesAndNewlines),
                    nearMiss: precision > nearMissPrecision && differOnly(inside: bars, packedOld, packedNew)
                        && isNearMiss(decoded, image, perceptualPrecision: perceptualPrecision))
}

/// Foundation's description of a file error, with the POSIX reason under it: some of Foundation's give none.
private func systemReason(_ error: any Error) -> String {
    let text = error.localizedDescription
    guard let cause = (error as NSError).userInfo[NSUnderlyingErrorKey] as? NSError, cause.domain == NSPOSIXErrorDomain else { return text }
    return "\(text) (\(String(cString: strerror(Int32(cause.code)))))"
}

/// `image` redrawn at its own pixel size as 8-bit sRGB RGBA with packed rows (4 × width bytes).
func packedRGBA(_ image: CGImage, scale: CGFloat) -> UIImage? {
    let bytesPerRow = image.width * 4
    let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    var pixels = Data(count: bytesPerRow * image.height)
    guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                                      bytesPerRow: bytesPerRow, space: space, bitmapInfo: info.rawValue) else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return true
    }
    guard drawn, let provider = CGDataProvider(data: pixels as CFData),
          let packed = CGImage(width: image.width, height: image.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: bytesPerRow,
                               space: space, bitmapInfo: info, provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    else { return nil }
    return UIImage(cgImage: packed, scale: scale, orientation: .up)
}

/// Whether swift-snapshot-testing 1.19.7's `normalizedComponentDiff` stays in bounds on this pair. It reads
/// `width × height × 4` bytes of the reference's data, and of the actual image's data after a PNG round trip,
/// without checking either; this fetches both the same way.
func differenceGeneratorCanRead(_ reference: UIImage, _ actual: UIImage) -> Bool {
    guard let old = reference.cgImage, let png = actual.pngData(), let new = UIImage(data: png)?.cgImage,
          let oldData = old.dataProvider?.data, let newData = new.dataProvider?.data else { return false }
    let needed = old.width * old.height * 4
    return CFDataGetLength(oldData) >= needed && CFDataGetLength(newData) >= needed
}

/// Compares (or records) the canvas screenshot at the unit's snapshot path, launching the state again when it must.
@MainActor
func snapshotStep(
    _ first: UIImage, bars: [CGRect], unit: RunUnit, plan: RunPlan, record: SnapshotRecord, unitIsClean: Bool, relaunch: () -> LaunchedImage
) -> SnapshotOutcome {
    settledSnapshot(
        first,
        bars: bars,
        unitIsClean: unitIsClean,
        reference: snapshotPath(directory: plan.snapshot.directory, unit: unit),
        failedImage: failedSnapshotPath(reportPath: plan.reportPath, unit: unit),
        record: record,
        precision: plan.snapshot.precision,
        perceptualPrecision: plan.snapshot.perceptualPrecision,
        relaunch: relaunch
    )
}
