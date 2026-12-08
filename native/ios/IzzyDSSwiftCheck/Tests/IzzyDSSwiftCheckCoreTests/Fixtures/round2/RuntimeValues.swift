// test input: parameters and bindings without a value are runtime values (ruling R1)
import SwiftUI

struct RuntimeValues: View {
    let gap: CGFloat
    let gaps: [CGFloat]
    let pair: (CGFloat, CGFloat)

    init(inset: CGFloat, gaps: [CGFloat], pair: (CGFloat, CGFloat)) {
        self.gap = inset
        self.gaps = gaps
        self.pair = pair
        _ = Text("a").padding(inset)
    }

    var body: some View {
        VStack {
            Text("b").padding(gap)
            ForEach(gaps, id: \.self) { item in Text("c").padding(item) }
            ForEach(gaps, id: \.self) { Text("d").padding($0) }
            GeometryReader { proxy in Text("e").frame(width: proxy.size.width) }
            row(spacing: gap)
        }
    }

    func row(spacing: CGFloat) -> some View {
        let (lead, trail) = pair
        return HStack(spacing: spacing) {
            Text("f").padding(.leading, lead).padding(.trailing, trail)
        }
    }
}
