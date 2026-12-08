// test input: unannotated @Entry types, iteration edges, root marking (rows K5, K6, K8)
import SwiftUI

struct ThemeA { var fade: Double = 0.45 }

extension EnvironmentValues {
    @Entry var themeA = ThemeA()
}

struct Edges: View {
    @Environment(\.themeA) private var themeA
    let widths: [Double] = [1, 2, 3]
    let ratios: [Double] = [0.5, 0.25]
    let flags: [Double] = [1, 0]
    let counts: [Double] = [1, 2]
    let compact: Bool
    var body: some View {
        VStack {
            Text("a").animation(.easeIn(duration: themeA.fade), value: compact)
            ForEach(widths.indices, id: \.self) { index in Text("b").padding(CGFloat(index)) }
            ForEach(0..<ratios.count, id: \.self) { index in Text("c").padding(CGFloat(index)) }
            Text("d").padding(flags.first == 1 ? DS.Space.inlineMd : 0)
            Text("e").padding(CGFloat(counts.count) * DS.Space.inlineMd)
        }
    }
}
