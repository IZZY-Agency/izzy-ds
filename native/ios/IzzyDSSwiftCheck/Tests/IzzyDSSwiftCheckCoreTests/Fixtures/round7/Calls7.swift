// test input: function results in arithmetic (row J5)
import SwiftUI

func gutter7() -> CGFloat { 13 }

struct Calls7: View {
    var body: some View {
        GeometryReader { proxy in
            VStack {
                Text("a").padding(gutter7() * 2)
                Text("b").padding(max(13, 0) + 0)
                Text("c").padding(CGFloat(13).rounded() + 0)
                Text("d").padding([13, 8][0])
                Text("e").padding(max(proxy.size.width, DS.Space.inlineMd) / 2)
                Text("f").padding(proxy.size.width.rounded() / 2)
            }
        }
    }
}
