// test input: `strokeBorder` and every other shape-drawing call that takes a `lineWidth:`
import Charts
import SwiftUI

struct StrokeBorders: View {
    var body: some View {
        VStack {
            Rectangle().strokeBorder(lineWidth: 3)
            Rectangle().strokeBorder(Color.ds.actionPrimary, lineWidth: 4)
            Circle().fill(Color.ds.surfaceRaised).strokeBorder(Color.ds.actionPrimary, lineWidth: 5)
            Rectangle().strokeBorder(style: StrokeStyle(lineWidth: 6))
            Rectangle().strokeBorder(Color.ds.actionPrimary, lineWidth: DS.Space.inlineMd)
            Rectangle().strokeBorder(lineWidth: DS.Space.inlineMd)
            Rectangle().strokeBorder(lineWidth: 0)
            Rectangle().strokeBorder(.red, lineWidth: 0)
            Rectangle().stroke(lineWidth: 7)
            Rectangle().stroke(Color.ds.actionPrimary, lineWidth: 8)
            Circle().fill(Color.ds.surfaceRaised).stroke(Color.ds.actionPrimary, lineWidth: 9)
            Canvas { context, size in
                let path = Path(CGRect(origin: .zero, size: size))
                context.stroke(path, with: .color(Color.ds.actionPrimary), lineWidth: 10)
                context.stroke(path, with: .color(Color.ds.actionPrimary), lineWidth: DS.Space.inlineMd)
            }
            Chart {
                PointMark(x: .value("X", 1), y: .value("Y", 1)).symbol(BasicChartSymbolShape.circle.strokeBorder(lineWidth: 11))
            }
            Text("Title").border(Color.ds.actionPrimary, width: 12)
        }
    }
}
