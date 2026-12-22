import SnapshotTesting
import UIKit

/// A unit is launched this many times at most, its first launch included.
let maxLaunches = 5

/// The share of equal pixels from which a mismatch is a near miss.
let nearMissPrecision: Float = 0.9999

/// What a further launch of a unit's state gave.
enum LaunchedImage {
    case image(UIImage)
    /// The state did not come up as on the first launch; the text says what was wrong.
    case unusable(String)
}

/// The snapshot step of one unit, with as many launches as its picture needs.
///
/// iOS chooses some renderings once per launch: the glass around a navigation bar's item comes out in one of two
/// ways, a few pixels apart (measured on iOS 27.0: about 1 launch in 5 draws the less common one, and every
/// screenshot within a launch is the same). A strict comparison would fail at random, and a tolerance or a mask would
/// hide real changes, so the state is launched again instead:
///
/// - Compare: only a near miss (`nearMissPrecision`) in a unit with nothing else wrong is launched again, up to
///   `maxLaunches` in all. Only a full match at the plan's precision passes, and a launch further away fails at once.
/// - Record: a picture is written once two launches in a row give the same pixels. When they are a hair apart,
///   all `maxLaunches` run and the rendering seen most often is written (of two seen as often, the first seen).
///   Launches further apart than a hair, or five different pictures, record nothing: that is an error of the unit.
///
/// - Parameter unitIsClean: no other issue in the unit. A finding is never retried away.
/// - Parameter relaunch: launches the unit's state again and takes its picture.
func settledSnapshot(
    _ first: UIImage,
    unitIsClean: Bool,
    reference: String,
    failedImage: String,
    record: SnapshotRecord,
    precision: Float,
    perceptualPrecision: Float,
    relaunch: () -> LaunchedImage
) -> SnapshotOutcome {
    func step(_ image: UIImage, _ record: SnapshotRecord) -> SnapshotOutcome {
        compareSnapshot(image, reference: reference, failedImage: failedImage, record: record, precision: precision, perceptualPrecision: perceptualPrecision)
    }
    if record == .all || (record == .missing && !FileManager.default.fileExists(atPath: reference)) {
        switch settledRecording(first, perceptualPrecision: perceptualPrecision, relaunch: relaunch) {
        case .settled(let image, let launches): return step(image, record).after(launches)
        case .unsettled(let detail, let launches): return SnapshotOutcome(snapshot: "skipped", issue: nil, error: detail, launches: launches)
        }
    }

    var outcome = step(first, record)
    var launches = 1
    while unitIsClean, outcome.nearMiss, outcome.error == nil, launches < maxLaunches {
        launches += 1
        switch relaunch() {
        case .image(let image): outcome = step(image, record)
        case .unusable(let detail): return SnapshotOutcome(snapshot: "skipped", issue: nil, error: "launch \(launches): \(detail)", launches: launches)
        }
    }
    guard launches == maxLaunches, outcome.nearMiss, let issue = outcome.issue else { return outcome.after(launches) }
    let text = "\(issue.message); no full match in \(launches) launches, each of them a near miss: "
        + "the reference may show the less common rendering; record it again"
    return SnapshotOutcome(snapshot: outcome.snapshot, issue: Issue(rule: issue.rule, message: text, element: issue.element), error: outcome.error, launches: launches)
}

private enum Recording {
    case settled(UIImage, launches: Int)
    case unsettled(String, launches: Int)
}

/// The picture to record, as `settledSnapshot` says.
private func settledRecording(_ first: UIImage, perceptualPrecision: Float, relaunch: () -> LaunchedImage) -> Recording {
    func unreadable(_ launch: Int) -> Recording {
        .unsettled("the screenshot of launch \(launch) could not be redrawn as 8-bit RGBA, so nothing was recorded", launches: launch)
    }
    guard let firstPixels = pixelData(first) else { return unreadable(1) }
    // Every distinct picture in the order seen, and how many launches drew it.
    var seen = [(image: first, pixels: firstPixels, count: 1)]
    for launch in 2...maxLaunches {
        let image: UIImage
        switch relaunch() {
        case .image(let drawn): image = drawn
        case .unusable(let detail): return .unsettled("launch \(launch): \(detail)", launches: launch)
        }
        guard let pixels = pixelData(image) else { return unreadable(launch) }
        if let known = seen.firstIndex(where: { $0.pixels == pixels }) {
            seen[known].count += 1
        } else if isNearMiss(first, image, perceptualPrecision: perceptualPrecision) {
            seen.append((image, pixels, 1))
        } else {
            return .unsettled("launches 1 and \(launch) drew different screens, so nothing was recorded: the state must draw the same picture on every launch", launches: launch)
        }
        if launch == 2, seen.count == 1 { return .settled(first, launches: 2) }
    }
    let most = seen.map(\.count).max() ?? 0
    guard most > 1, let common = seen.first(where: { $0.count == most }) else {
        return .unsettled("no two of \(maxLaunches) launches drew the same picture, so nothing was recorded: the state must draw the same picture on every launch", launches: maxLaunches)
    }
    return .settled(common.image, launches: maxLaunches)
}

/// The image's size and its pixels as packed RGBA: equal for the same picture only.
private func pixelData(_ image: UIImage) -> Data? {
    guard let source = image.cgImage, let packed = packedRGBA(source, scale: image.scale)?.cgImage,
          let bytes = packed.dataProvider?.data as Data? else { return nil }
    return Data("\(source.width)x\(source.height)\n".utf8) + bytes
}

/// Whether two pictures of one size differ in less than a hair of their pixels, each judged as the comparison does.
func isNearMiss(_ one: UIImage, _ other: UIImage, perceptualPrecision: Float) -> Bool {
    guard let old = one.cgImage, let new = other.cgImage, old.width == new.width, old.height == new.height,
          let packedOld = packedRGBA(old, scale: one.scale), let packedNew = packedRGBA(new, scale: other.scale),
          differenceGeneratorCanRead(packedOld, packedNew) else { return false }
    return Diffing<UIImage>.image(precision: nearMissPrecision, perceptualPrecision: perceptualPrecision, scale: one.scale).diffV2(packedOld, packedNew) == nil
}

private extension SnapshotOutcome {
    func after(_ launches: Int) -> SnapshotOutcome {
        SnapshotOutcome(snapshot: snapshot, issue: issue, error: error, launches: launches)
    }
}
