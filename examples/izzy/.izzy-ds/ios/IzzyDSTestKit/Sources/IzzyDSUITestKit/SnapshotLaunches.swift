import SnapshotTesting
import UIKit

/// A unit is launched this many times at most, its first launch included.
let maxLaunches = 5

/// The share of pixels the comparison does not count as different from which a mismatch is a near miss.
let nearMissPrecision: Float = 0.9999

/// What a further launch of a unit's state gave.
enum LaunchedImage {
    /// The picture, and where the system's bars are in it, in its own pixels (`barFrames`).
    case image(UIImage, bars: [CGRect])
    /// The state did not come up as on the first launch; the text says what was wrong.
    case unusable(String)
}

/// The snapshot step of one unit, with as many launches as its picture needs.
///
/// iOS chooses some renderings once per launch: the glass around a navigation bar's item comes out in one of two
/// ways, a few pixels apart (measured on iOS 27.0: about 1 launch in 5 draws the less common one, and every
/// screenshot within a launch is the same). Four near-black pixels of the two are just past the comparison's threshold,
/// so it would fail at random; a wider threshold or a mask would hide real changes, so the state is launched again:
///
/// - Compare: only a near miss (`nearMissPrecision`) whose every unequal pixel lies inside a system bar's frame, in a
///   unit with nothing else wrong, is launched again, up to `maxLaunches` in all. A later launch
///   passes only by the comparison the first one had, with the same threshold; one further away fails at once.
/// - Record: launches 1 and 2 settle it when they give the same pixels. When they are a hair apart, all `maxLaunches`
///   run, whatever a later pair gives, and the rendering seen most often is written (of two seen as often, the first
///   seen). Launches further apart than a hair, or five different pictures, are an error of the unit: nothing is
///   written, and an old reference stays as it was.
///
/// - Parameter bars: where the system's bars are in `first` (`barFrames`); with none, no launch is repeated to compare.
/// - Parameter unitIsClean: no other issue in the unit. A finding is never retried away.
/// - Parameter relaunch: launches the unit's state again and takes its picture.
func settledSnapshot(
    _ first: UIImage,
    bars: [CGRect],
    unitIsClean: Bool,
    reference: String,
    failedImage: String,
    record: SnapshotRecord,
    precision: Float,
    perceptualPrecision: Float,
    relaunch: () -> LaunchedImage
) -> SnapshotOutcome {
    func step(_ image: UIImage, _ bars: [CGRect], _ record: SnapshotRecord) -> SnapshotOutcome {
        compareSnapshot(image, bars: bars, reference: reference, failedImage: failedImage, record: record, precision: precision, perceptualPrecision: perceptualPrecision)
    }
    if record == .all || (record == .missing && !FileManager.default.fileExists(atPath: reference)) {
        switch settledRecording(first, perceptualPrecision: perceptualPrecision, relaunch: relaunch) {
        case .settled(let image, let launches): return step(image, bars, record).after(launches)
        case .unsettled(let detail, let launches): return SnapshotOutcome(snapshot: "skipped", issue: nil, error: detail, launches: launches)
        }
    }

    var outcome = step(first, bars, record)
    var launches = 1
    while unitIsClean, outcome.nearMiss, outcome.error == nil, launches < maxLaunches {
        launches += 1
        switch relaunch() {
        case .image(let image, let bars): outcome = step(image, bars, record)
        case .unusable(let detail): return SnapshotOutcome(snapshot: "skipped", issue: nil, error: "launch \(launches): \(detail)", launches: launches)
        }
    }
    guard launches == maxLaunches, outcome.nearMiss, let issue = outcome.issue else { return outcome.after(launches) }
    let text = "\(issue.message); no match in \(launches) launches, each of them a near miss: "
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
        case .image(let drawn, _): image = drawn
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

/// The frames of the system's bars (`systemBarTypes`) in a picture of the canvas, in the picture's pixels. A bar that
/// covers the whole canvas is left out, since everything lies inside it: SwiftUI gives each `NavigationStack` an empty
/// toolbar as large as the screen (iOS 27.0). It fails closed: with no one element `canvas`, or a picture that is not
/// the canvas's size, no position can be told and there are none. Bars of another window than the canvas's, or with no
/// window known for the canvas, do not count.
func barFrames(in infos: [ElementInfo], canvas identifier: String, pixels: CGSize, scale: CGFloat) -> [CGRect] {
    guard let (canvas, bars) = canvasGeometry(in: infos, canvas: identifier).map({ ($0.canvas, $0.bars) }),
          (canvas.width * scale).rounded() == pixels.width, (canvas.height * scale).rounded() == pixels.height else { return [] }
    return bars.filter { !$0.contains(canvas) }.map {
        CGRect(x: ($0.minX - canvas.minX) * scale, y: ($0.minY - canvas.minY) * scale, width: $0.width * scale, height: $0.height * scale)
    }
}

/// Where a tree has the canvas and the system's bars of its window, in points of the screen.
struct CanvasGeometry: Equatable {
    let canvas: CGRect
    /// Every bar, one that covers the whole canvas included.
    let bars: [CGRect]
}

/// The identifiers of every element that carries a canvas identifier.
func canvasIdentifiers(in infos: [ElementInfo]) -> [String] {
    infos.map(\.identifier).filter { $0.hasPrefix("izzy-ds.canvas") }
}

/// The geometry of the one element `canvas` in `infos`; `nil` when there is none, or several, or it is in no window.
func canvasGeometry(in infos: [ElementInfo], canvas identifier: String) -> CanvasGeometry? {
    let shown = infos.filter { $0.identifier == identifier }
    guard shown.count == 1, let canvas = shown.first, let window = canvas.window else { return nil }
    return CanvasGeometry(canvas: canvas.frame, bars: infos.filter { systemBarTypes.contains($0.elementType) && $0.window == window }.map(\.frame))
}

/// The picture of the canvas `identifier`, which must be there, in front, alone, when `tree` is read before `capture`.
/// `tree` is read again after it: a relaunch needs to know where the bars are in the picture, and one read could tell of
/// a moment before it. So the picture carries bars only when both reads succeeded and gave the same geometry; with none,
/// a failed comparison stands (`settledSnapshot`).
@MainActor
func canvasPicture(of identifier: String, foreground: () -> Bool, tree: () throws -> [ElementInfo], capture: () -> UIImage) -> LaunchedImage {
    let now = foreground()
    let before = (try? tree()) ?? []
    let matches = canvasIdentifiers(in: before)
    if let problem = canvasPresenceProblem(foreground: now, matches: matches)
        ?? (matches.first == identifier ? nil : "the canvas changed to \(matches.first ?? "none")") {
        return .unusable("gallery canvas not usable before the screenshot: \(problem)")
    }
    let image = capture()
    guard let after = try? tree(), let drawn = canvasGeometry(in: before, canvas: identifier),
          canvasGeometry(in: after, canvas: identifier) == drawn else { return .image(image, bars: []) }
    let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
    return .image(image, bars: barFrames(in: before, canvas: identifier, pixels: pixels, scale: image.scale))
}

/// Whether every unequal pixel of two packed pictures of one size (`packedRGBA`) lies wholly inside one of `bars`.
/// Unequal means any difference at all, not one the comparison counts.
func differOnly(inside bars: [CGRect], _ one: UIImage, _ other: UIImage) -> Bool {
    guard !bars.isEmpty, let old = one.cgImage, let new = other.cgImage, old.width == new.width, old.height == new.height,
          let oldData = old.dataProvider?.data as Data?, let newData = new.dataProvider?.data as Data? else { return false }
    let (width, height) = (old.width, old.height), row = width * 4
    guard oldData.count >= row * height, newData.count >= row * height else { return false }
    return oldData.withUnsafeBytes { a in
        newData.withUnsafeBytes { b in
            for y in 0..<height where memcmp(a.baseAddress! + y * row, b.baseAddress! + y * row, row) != 0 {
                for x in 0..<width where memcmp(a.baseAddress! + y * row + x * 4, b.baseAddress! + y * row + x * 4, 4) != 0 {
                    guard bars.contains(where: { $0.contains(CGRect(x: x, y: y, width: 1, height: 1)) }) else { return false }
                }
            }
            return true
        }
    }
}

private extension SnapshotOutcome {
    func after(_ launches: Int) -> SnapshotOutcome {
        SnapshotOutcome(snapshot: snapshot, issue: issue, error: error, launches: launches)
    }
}
