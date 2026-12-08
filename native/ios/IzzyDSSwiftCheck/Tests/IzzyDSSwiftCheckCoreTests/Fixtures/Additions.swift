// test input: rules added in review, and modifier/call kind matching
import SwiftUI

struct Additions: View {
    var body: some View {
        VStack {
            Circle().fill(RadialGradient(stops: [.init(color: .red, location: 0), Gradient.Stop(color: Color.ds.actionPrimary, location: 1)], center: .center, startRadius: 0, endRadius: 10))
            Rectangle().fill(LinearGradient(gradient: Gradient(colors: [.blue]), startPoint: .top, endPoint: .bottom))
            LazyVGrid(columns: [GridItem(.fixed(100)), GridItem(.adaptive(minimum: 80))]) { Text("a") }
            Text("b").animation(.spring(response: 0.3, dampingFraction: 0.7), value: true)
            Color(.systemBackground)
            Text("c").padding(CardLayout.padding(13))
            Text("d").padding(DS.Space.inlineMd).modifier(Player().linear(duration: 0.2))
        }
    }
}

extension View {
    func card() -> some View { padding(13) }
}
