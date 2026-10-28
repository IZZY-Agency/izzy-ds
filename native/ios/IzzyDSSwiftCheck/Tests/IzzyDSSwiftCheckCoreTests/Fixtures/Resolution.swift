// test input: identifier resolution through getters, self, if and switch, and a cycle
import SwiftUI

struct Resolution: View {
    enum Size { case small, large }
    let size: Size
    let on: Bool
    var getterGap: CGFloat { DS.Space.inlineMd }
    static let loopA = loopB
    static let loopB = loopA

    var body: some View {
        let picked = if on { DS.Space.inlineMd } else { DS.Space.inlineMd }
        let switched = switch size {
        case .small: DS.Space.inlineMd
        case .large: DS.Space.inlineMd
        }
        return VStack {
            Text("a").padding(self.getterGap)
            Text("b").padding(picked)
            Text("c").padding(switched)
            Text("d").padding(try (DS.Space.inlineMd))
            Text("f").padding(loopA)
            Text("g").padding(on ? DS.Space.inlineMd : 13)
        }
    }
}
