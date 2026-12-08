// test input: arithmetic (row H2)
import SwiftUI

struct Inner6: View {
    let spacing: CGFloat
    var body: some View { VStack(spacing: spacing) { Text("i") } }
}

struct Top: View {
    let spacing: CGFloat
    var body: some View { Inner6(spacing: spacing) }
}

struct Arithmetic: View {
    var body: some View {
        GeometryReader { proxy in
            VStack {
                Top(spacing: proxy.size.width / 3)
                Text("a").padding(proxy.size.width * 0.1)
                Text("b").padding(-DS.Space.inlineMd)
                Text("c").padding(DS.Space.inlineMd * 2)
                Text("d").padding(8 * 2)
                Top(spacing: DS.Space.inlineMd * 2)
            }
        }
    }
}
