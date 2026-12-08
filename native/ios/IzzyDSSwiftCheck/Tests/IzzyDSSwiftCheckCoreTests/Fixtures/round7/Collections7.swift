// test input: closure parameters of collection iteration (row J11)
import SwiftUI

struct Gaps7: View {
    let gaps: [CGFloat] = [4, 8, 13]
    let radii: [CGFloat] = [2, 6]
    let labels: [Double] = [1.5, 2.5]
    var body: some View {
        VStack {
            ForEach(gaps, id: \.self) { gap in Text("g").padding(gap) }
            let shapes = radii.map { radius in RoundedRectangle(cornerRadius: radius) }
            Text("\(labels.count) \(shapes.count)")
        }
    }
}
