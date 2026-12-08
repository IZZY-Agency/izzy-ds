// test input: idiomatic values the review rulings allow
import SwiftUI
import UIKit

struct Rulings: View {
    let ui = UIColor(Color.ds.textDefault)
    var body: some View {
        VStack(spacing: .zero) {
            Spacer(minLength: 0)
            Text("a").offset(x: 0, y: .zero)
            Text("b").cornerRadius(0)
            Text("c").foregroundStyle(.primary, .tertiary, .quinary)
            Text("d").shadow(color: .clear, radius: DS.Radius.control)
            Text("e").toolbarBackground(.hidden, for: .navigationBar)
            Text("f").foregroundStyle(LinearGradient(colors: [Color.ds.actionPrimary, Color.ds.surfaceRaised], startPoint: .top, endPoint: .bottom))
            Text("g").padding(.init(top: DS.Space.inlineMd, leading: 0, bottom: DS.Space.inlineMd, trailing: 0))
            LazyVGrid(columns: [GridItem(.flexible(minimum: 0, maximum: .infinity))]) { Text("h") }
        }
    }
}
