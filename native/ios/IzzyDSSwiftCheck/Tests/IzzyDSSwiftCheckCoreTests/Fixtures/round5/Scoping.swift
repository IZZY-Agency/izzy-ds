// test input: globals after members, and optional bindings of the same name (rows G2, G7)
import SwiftUI

let gutter: CGFloat = 13

struct Panel: View {
    let gutter: CGFloat = DS.Space.inlineMd
    var body: some View { Text("a").padding(gutter) }
}

struct Plain: View {
    var body: some View { Text("b").padding(gutter) }
}

struct Inset: View {
    let inset: CGFloat?
    let radius: CGFloat?
    var body: some View {
        if let inset = inset {
            Text("c").padding(inset)
        }
    }
    func rounded() -> some View {
        guard let radius = radius else { return AnyView(Text("d")) }
        return AnyView(Text("d").cornerRadius(radius))
    }
}
