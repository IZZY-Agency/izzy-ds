import Testing
@testable import IzzyDSUITestKit

// test input: a scripted app (one probe result after another) and a clock that only the script moves.
private let expected = "izzy-ds.canvas|state=Button/default|scheme=light|contrast=standard|size=large|dir=ltr|fonts=ok"
private let good = CanvasPresence(foreground: true, matches: [expected])
private let twice = CanvasPresence(foreground: true, matches: [expected, expected])
private let background = CanvasPresence(foreground: false, matches: [expected])
private let none = CanvasPresence(foreground: true, matches: [])

/// Runs the wait against `script` (its last result repeats); each probe takes `cost` seconds.
private func wait(_ script: [CanvasPresence], cost: [Double] = [0.1]) -> (arrival: CanvasArrival, probes: Int) {
    var time = ContinuousClock.now
    var probes = 0
    let arrival = awaitCanvas(expected: expected, now: { time }, pause: { time = time.advanced(by: .milliseconds(250)) }) {
        time = time.advanced(by: .seconds(cost[min(probes, cost.count - 1)]))
        defer { probes += 1 }
        return script[min(probes, script.count - 1)]
    }
    return (arrival, probes)
}

@Suite struct CanvasWait {
    // U10
    @Test func waitsOutASecondCanvasThatGoesAway() {
        #expect(wait([none, twice, twice, good]).arrival == .shown(expected))
    }

    @Test func waitsOutABriefBackgroundState() {
        #expect(wait([background, background, good]).arrival == .shown(expected))
    }

    @Test func onlyTheStateAtTheDeadlineIsAnError() {
        let stillTwice = wait([twice])
        #expect(stillTwice.arrival == .unusable(detail: "gallery canvas not usable: 2 elements carry a canvas identifier (expected one)"))
        #expect(stillTwice.probes > 30, "it kept probing for the whole window, \(stillTwice.probes) probes")
        #expect(wait([twice, background]).arrival == .unusable(detail: "gallery canvas not usable: the app is not in the foreground"))
        #expect(wait([twice, none]).arrival == .unusable(detail: "gallery config not applied: expected \(expected), got no canvas within 15 s"))
    }

    /// The clock starts before the first probe, so a probe that takes the whole window is too late.
    @Test func theFirstProbeCountsAgainstTheDeadline() {
        let slow = wait([good], cost: [20])
        #expect(slow.arrival == .unusable(detail: "gallery canvas not usable: it was ready only after 15 s"))
        #expect(slow.probes == 1)
    }

    @Test func aLastProbeThatReturnsAfterTheDeadlineIsNotAccepted() {
        #expect(wait([none, good], cost: [1, 20]).arrival == .unusable(detail: "gallery canvas not usable: it was ready only after 15 s"))
        #expect(wait([none, good], cost: [1, 13]).arrival == .shown(expected))
    }
}
