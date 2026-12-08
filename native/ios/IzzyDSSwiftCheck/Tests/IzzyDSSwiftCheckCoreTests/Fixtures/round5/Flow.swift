// test input: values forwarded one step to a constrained position (row G1)
import SwiftUI

struct Inner: View {
    let gap: CGFloat
    var body: some View { Text("i").padding(gap) }
}

struct Outer: View {
    let gap: CGFloat
    var body: some View { Inner(gap: gap) }
}

struct Stored: View {
    let gap: CGFloat
    init(spacing: CGFloat) { self.gap = spacing }
    var body: some View { Text("s").padding(gap) }
}

func spaced(_ amount: CGFloat) -> some View { Inner(gap: amount) }

struct PadModifier: ViewModifier {
    let amount: CGFloat
    func body(content: Content) -> some View { content.padding(amount) }
}

extension View {
    func pad(_ amount: CGFloat) -> some View { modifier(PadModifier(amount: amount)) }
}

struct Product { let price: Double }

struct Flow: View {
    var body: some View {
        VStack {
            Outer(gap: 13)
            Stored(spacing: 14)
            spaced(15)
            Text("p").pad(16)
            Outer(gap: DS.Space.inlineMd)
            let _ = Product(price: 9.99)
        }
    }
}
