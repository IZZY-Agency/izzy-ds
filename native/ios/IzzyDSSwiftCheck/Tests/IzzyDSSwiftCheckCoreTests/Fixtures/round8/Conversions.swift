// test input: numeric conversions and calls in constrained positions (rows K3, K4)
import SwiftUI

func columnWidth(_ proxy: GeometryProxy) -> CGFloat { proxy.size.width / 3 }
func gutterWidth() -> CGFloat { 13 }

struct Conversions: View {
    let depth: Int
    let items: [String]
    var body: some View {
        GeometryReader { proxy in
            VStack {
                Text("a").padding(CGFloat(depth + 1) * DS.Space.inlineMd)
                Text("b").padding(CGFloat(items.count - 1) * DS.Space.inlineMd)
                Text("c").frame(width: columnWidth(proxy))
                Text("d").frame(width: max(proxy.size.width - DS.Space.inlineMd * 2, 0))
                Text("e").frame(height: min(DS.Space.inlineMd, proxy.size.height))
                Text("f").frame(width: proxy.size.width.rounded())
                Text("g").frame(width: min(proxy.size.width, 400))
                Text("h").frame(width: gutterWidth())
            }
        }
    }
}
