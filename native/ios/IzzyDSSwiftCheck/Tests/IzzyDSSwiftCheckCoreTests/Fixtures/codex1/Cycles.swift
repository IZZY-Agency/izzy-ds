// test input: the independent review of PR #91, finding S13
import SwiftUI

struct Metrics {
    var gap: CGFloat { gap * 2 }
}

struct Mutual {
    var wide: CGFloat { narrow * 2 }
    var narrow: CGFloat { wide / 2 }
    var clamped: CGFloat { max(clamped * 2, DS.Space.inlineMd) }
    var rounded: CGFloat { (rounded + DS.Space.inlineMd).rounded() }
}

struct Recursive: View {
    let depth: Int

    func inset(_ n: Int) -> CGFloat { n == 0 ? 0 : inset(n - 1) + DS.Space.inlineMd }
    var step: CGFloat { depth == 0 ? 0 : step + DS.Space.inlineMd }

    var body: some View {
        Text("Title").padding(inset(depth)).padding(step)
    }
}

// A colour that reaches itself through a chain's argument: the same lost path, outside arithmetic.
struct Blend: View {
    var blend: Color { Color.ds.textDefault.mix(with: blend, by: DS.Opacity.muted) }

    var body: some View { Text("Title").foregroundStyle(blend) }
}
