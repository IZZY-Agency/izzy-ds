// test input: arguments of calls chained on a registry colour (ruling R6, refined in round 4)
import SwiftUI

struct ChainArguments: View {
    let alpha = 0.5
    var body: some View {
        VStack {
            Text("a").background(Color.ds.surfaceRaised.ignoresSafeArea(edges: .bottom))
            Text("b").background(Color.ds.surfaceRaised.ignoresSafeArea(.container, edges: .all))
            Text("c").background(Color.ds.surfaceRaised.ignoresSafeArea(edges: Edge.Set.top))
            Text("d").foregroundStyle(Color.ds.textDefault.opacity(0.5))
            Text("e").foregroundStyle(Color.ds.textDefault.mix(with: .red, by: 0))
            Text("f").foregroundStyle(Color.ds.textDefault.mix(with: Color.ds.actionPrimary, by: 0))
            Text("g").foregroundStyle(Color.ds.textDefault.opacity(alpha))
            Text("h").foregroundStyle(Color.ds.textDefault.mix(with: Color(red: 1, green: 0, blue: 0), by: 0))
        }
    }
}
