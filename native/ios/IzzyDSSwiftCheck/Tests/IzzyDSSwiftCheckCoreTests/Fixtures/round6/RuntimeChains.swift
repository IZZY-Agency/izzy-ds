// test input: chains rooted in runtime values, and member-only fallback (row H3)
import SwiftUI

struct Item6 { var width: Double = 120 }

struct Geo: View {
    var body: some View {
        GeometryReader { proxy in
            let width = 300.0
            Text("g").frame(width: proxy.size.width)
        }
    }
}

struct M6 { var gap: CGFloat = DS.Space.inlineMd }
func makeModel() -> M6 { M6() }

struct Model6: View {
    var body: some View {
        let model = makeModel()
        let gap = 13.0
        _ = gap
        return Text("m").padding(model.gap)
    }
}
