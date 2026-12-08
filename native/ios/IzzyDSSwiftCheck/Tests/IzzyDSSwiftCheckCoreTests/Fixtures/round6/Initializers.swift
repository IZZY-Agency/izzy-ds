// test input: self.init, tuple constants, .constant bindings (row H11)
import SwiftUI

struct Gauge: View {
    let size: CGFloat
    init(_ size: CGFloat) { self.size = size }
    init(compact: Bool) { self.init(compact ? 7 : 9) }
    var body: some View { Circle().frame(width: size) }
}

struct Knob: View {
    @Binding var radius: CGFloat
    var body: some View { Circle().cornerRadius(radius) }
}

struct Initializers: View {
    let metrics: (gap: CGFloat, radius: CGFloat) = (13, 8)
    let tokens: (gap: CGFloat, radius: CGFloat) = (DS.Space.inlineMd, DS.Radius.control)
    var body: some View {
        VStack {
            Knob(radius: .constant(12))
            Knob(radius: Binding.constant(DS.Radius.control))
        }
    }
}
