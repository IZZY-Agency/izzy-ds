// test input: nested-type initializers, Self and bare calls (rows M3, M4, M8)
import SwiftUI

enum Theme10 {
    struct Palette {
        func rawRadius() -> CGFloat { 14 }
        func radius() -> CGFloat { DS.Radius.control }
    }
}

struct Motion10 {
    var fade: Double = 0.3
    static let standard = Self()
}

extension View {
    func gap10() -> CGFloat { DS.Space.inlineMd }
}

struct Other10: View {
    func gap10() -> CGFloat { 13 }
    var body: some View { Text("o").padding(gap10()) }
}

struct Typed10: View {
    @State private var palette = Theme10.Palette()
    private let motion = Motion10.standard
    let on: Bool
    var body: some View {
        VStack {
            Text("a").cornerRadius(palette.rawRadius())
            Text("b").cornerRadius(palette.radius())
            Text("c").animation(.easeIn(duration: motion.fade), value: on)
            Text("d").padding(gap10())
            Text("e").padding(self.gap10())
        }
    }
}
