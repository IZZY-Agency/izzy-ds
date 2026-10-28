// test input: optional chaining, Color.clear chains, a raw chain through a name (rows H8, H9, H10)
import SwiftUI

struct Theme6 {
    var accent: Color = Color.ds.actionPrimary
    var gap: CGFloat = DS.Space.inlineMd
}

struct Swatch6: View {
    let tint: Color
    var body: some View { Rectangle().fill(tint) }
}

struct Chains: View {
    let theme: Theme6?
    let model: Theme6!
    let faded = Color.ds.textDefault.opacity(0.5)
    var body: some View {
        VStack {
            Text("a").tint(theme?.accent)
            Text("b").padding(theme?.gap ?? DS.Space.inlineMd)
            Text("c").padding(model!.gap)
            Text("d").background(Color.clear.frame(height: 0))
            Text("e").background(.clear.opacity(0))
            Swatch6(tint: faded)
        }
    }
}
