// test input: raw values passed to parameters and memberwise properties declared in context (ruling R2)
import SwiftUI

struct Card: View {
    let padding: CGFloat
    let tint: Color
    var body: some View { Text("a").padding(padding).foregroundStyle(tint) }
}

func badge(size: Double, _ insets: EdgeInsets) -> some View { Text("b").frame(width: size).padding(insets) }

struct CallSites: View {
    var body: some View {
        VStack {
            Card(padding: 13, tint: .red)
            Card(padding: DS.Space.inlineMd, tint: Color.ds.textDefault)
            Card(padding: 0, tint: .clear)
            Card(padding: -2.5, tint: Color(red: 1, green: 0, blue: 0))
            badge(size: 24, EdgeInsets(top: 13, leading: 0, bottom: 0, trailing: 0))
            badge(size: 0, .init(top: DS.Space.inlineMd, leading: 0, bottom: 0, trailing: 0))
        }
    }
}
