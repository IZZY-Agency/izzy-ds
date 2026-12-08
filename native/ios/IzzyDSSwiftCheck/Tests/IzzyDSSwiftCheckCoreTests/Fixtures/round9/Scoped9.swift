// test input: methods and nested types scoped to their owner (rows L2, L4)
import SwiftUI

struct ViewA9: View {
    private enum Metrics { static let fade: Double = 0.2 }
    let on: Bool
    func spacing() -> CGFloat { DS.Space.inlineMd }
    var body: some View { Text("a").padding(spacing()).animation(.easeIn(duration: Metrics.fade), value: on) }
}

struct ViewB9: View {
    private enum Metrics { static let fade: Double = DS.Motion.quick }
    let on: Bool
    func spacing() -> CGFloat { 13 }
    var body: some View { Text("b").padding(spacing()).animation(.easeIn(duration: Metrics.fade), value: on) }
}
