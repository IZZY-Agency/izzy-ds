import Foundation

public enum CanvasCheck: Equatable, Sendable {
    /// The canvas reports the requested state and traits; any fonts it lists are missing.
    case applied(missingFonts: [String])
    case notApplied(detail: String)
}

/// The canvas identifier up to and including `fonts=`: what the runner waits for.
public func canvasPrefix(_ expected: String) -> String {
    guard let range = expected.range(of: "|fonts=") else { return expected }
    return String(expected[..<range.upperBound])
}

/// Why the unit's `expectedCanvas` is not a whole v1 receipt for this unit, or nil:
/// `izzy-ds.canvas|state=<component>/<state>|scheme=<light|dark>|contrast=<standard|increased>|size=<large|accessibility5>|dir=<ltr|rtl>|fonts=ok`.
public func expectedCanvasProblem(_ unit: RunUnit) -> String? {
    let fields = unit.expectedCanvas.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
    func malformed(_ why: String) -> String { "expectedCanvas is malformed: \(why)" }
    guard fields.count == 7 else { return malformed("expected 7 '|'-separated fields, got \(fields.count)") }
    guard fields[0] == "izzy-ds.canvas" else { return malformed("it must start with 'izzy-ds.canvas'") }
    let allowed: [(name: String, values: [String], say: String)] = [
        ("scheme", ["light", "dark"], "light or dark"),
        ("contrast", ["standard", "increased"], "standard or increased"),
        ("size", ["large", "accessibility5"], "large or accessibility5"),
        ("dir", ["ltr", "rtl"], "ltr or rtl"),
    ]
    let key = "\(unit.component)/\(unit.state)"
    guard fields[1].hasPrefix("state=") else { return malformed("field 2 must be 'state=<component>/<state>'") }
    let state = String(fields[1].dropFirst("state=".count))
    guard state == key else { return malformed("state '\(state)' is not the unit's '\(key)'") }
    for (offset, trait) in allowed.enumerated() {
        let field = fields[2 + offset]
        guard field.hasPrefix(trait.name + "=") else { return malformed("field \(3 + offset) must be '\(trait.name)=…'") }
        let value = String(field.dropFirst(trait.name.count + 1))
        guard trait.values.contains(value) else { return malformed("\(trait.name) '\(value)' is not \(trait.say)") }
    }
    guard fields[6] == "fonts=ok" else { return malformed("fonts must be 'fonts=ok'") }
    return nil
}

/// The `dir` an expected canvas asks for, or nil.
func expectedDirection(_ expected: String) -> String? {
    expected.split(separator: "|").first { $0.hasPrefix("dir=") }.map { String($0.dropFirst("dir=".count)) }
}

/// Why the unit's launch arguments don't open exactly the unit's state in the expected direction, or nil:
/// `-izzy-ds-gallery` exactly once, naming `<component>/<state>`, and `-izzy-ds-direction` exactly once,
/// agreeing with the expected canvas's `dir`.
public func launchArgumentProblem(_ unit: RunUnit) -> String? {
    let args = unit.launchArguments
    func single(_ flag: String) -> Result<String, ProblemText> {
        let at = args.indices.filter { args[$0] == flag }
        guard at.count == 1 else { return .failure(ProblemText("launch arguments hold \(flag) \(at.count) times (expected once)")) }
        guard at[0] + 1 < args.count else { return .failure(ProblemText("launch arguments end after \(flag) with no value")) }
        return .success(args[at[0] + 1])
    }
    let key = "\(unit.component)/\(unit.state)"
    switch single("-izzy-ds-gallery") {
    case .failure(let problem): return problem.text
    case .success(let opened) where opened != key: return "launch arguments open \(opened), not the unit's \(key)"
    case .success: break
    }
    switch single("-izzy-ds-direction") {
    case .failure(let problem): return problem.text
    case .success(let direction):
        let expected = expectedDirection(unit.expectedCanvas) ?? "?"
        if direction != expected {
            return "launch arguments ask for -izzy-ds-direction \(direction), but expectedCanvas has dir=\(expected)"
        }
    }
    return nil
}

struct ProblemText: Error {
    let text: String
    init(_ text: String) { self.text = text }
}

/// Why the app's presentation can't be trusted for this unit, or nil: it must be in the foreground, and at
/// most one element may carry a canvas identifier (none is reported by `checkCanvas`).
public func canvasPresenceProblem(foreground: Bool, matches: [String]) -> String? {
    guard foreground else { return "the app is not in the foreground" }
    guard matches.count <= 1 else { return "\(matches.count) elements carry a canvas identifier (expected one)" }
    return nil
}

/// What one probe of the app's tree saw.
struct CanvasPresence: Equatable, Sendable {
    let foreground: Bool
    /// The identifiers of every element that carries a canvas identifier.
    let matches: [String]
}

enum CanvasArrival: Equatable, Sendable {
    case shown(String)
    case unusable(detail: String)
}

/// How long the runner waits for the app to show the expected canvas.
let canvasTimeout: Duration = .seconds(15)

/// Probes until the app shows the expected canvas, alone and in front. The clock is monotonic, starts before
/// the first probe and is read after each one, so a probe that returns late is not accepted. Anything else
/// inside the window (a second canvas while a window is replaced, a moment in the background) is waited out:
/// only what the app shows at the deadline is an error.
func awaitCanvas(
    expected: String,
    now: () -> ContinuousClock.Instant = { ContinuousClock.now },
    pause: () -> Void = { Thread.sleep(forTimeInterval: 0.25) },
    probe: () -> CanvasPresence
) -> CanvasArrival {
    let prefix = canvasPrefix(expected)
    let deadline = now().advanced(by: canvasTimeout)
    while true {
        let presence = probe()
        let late = now() > deadline
        let ready = presence.foreground && presence.matches.count == 1 && presence.matches[0].hasPrefix(prefix)
        if ready && !late { return .shown(presence.matches[0]) }
        if now() >= deadline {
            if let problem = canvasPresenceProblem(foreground: presence.foreground, matches: presence.matches) {
                return .unusable(detail: "gallery canvas not usable: \(problem)")
            }
            if case .notApplied(let detail) = checkCanvas(expected: expected, got: presence.matches.first) {
                return .unusable(detail: detail)
            }
            return .unusable(detail: "gallery canvas not usable: it was ready only after 15 s")
        }
        pause()
    }
}

/// Compares the canvas the app reports with the one the plan expects. Missing fonts are an issue, not a
/// mismatch, but the list must name at least one family and no empty one; any other difference, an unknown
/// state or no canvas at all is a mismatch.
public func checkCanvas(expected: String, got: String?) -> CanvasCheck {
    let prefix = canvasPrefix(expected)
    func notApplied(_ got: String) -> CanvasCheck { .notApplied(detail: "gallery config not applied: expected \(expected), got \(got)") }
    guard let got else { return notApplied("no canvas within 15 s") }
    guard prefix != expected, got.hasPrefix(prefix) else { return notApplied(got) }
    let fonts = got.dropFirst(prefix.count)
    if fonts == "ok" { return .applied(missingFonts: []) }
    guard fonts.hasPrefix("missing:") else { return notApplied(got) }
    let names = fonts.dropFirst("missing:".count).split(separator: ",", omittingEmptySubsequences: false).map(String.init)
    guard !names.contains(where: \.isEmpty) else { return notApplied("\(got) (a missing-fonts list with an empty family name)") }
    return .applied(missingFonts: names)
}

public func fontIssues(_ missing: [String]) -> [Issue] {
    missing.map { Issue(rule: "ios/font-not-registered", message: "\($0) is not in UIFont.familyNames", element: $0, elementNumber: 1) }
}
