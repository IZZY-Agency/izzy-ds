// test input: closures on registry chains, constrained chain arguments, ?? precedence, enum-like branches (rows J3, J6, J8)
import SwiftUI

struct Chains7: View {
    let hitArea = Color.ds.surfaceRaised.onTapGesture { }
    let divider = Color.ds.surfaceRaised.frame(height: 1)
    let override: CGFloat?
    let round: Bool
    var body: some View {
        GeometryReader { proxy in
            VStack {
                Text("a").background(Color.clear.onAppear { })
                Text("b").padding(override ?? proxy.size.width / 10)
                ConcentricRectangle(corners: round ? .concentric : .fixed(DS.Radius.control))
                ConcentricRectangle(corners: round ? .concentric : 12)
            }
        }
    }
}
