// test input: the independent review of PR #91, finding S08
import SwiftUI

struct Strokes: View {
    var body: some View {
        VStack {
            Rectangle().stroke(style: .init(lineWidth: 3))
            Rectangle().stroke(Color.ds.actionPrimary, style: .init(lineWidth: 4, lineCap: .round))
            Rectangle().strokeBorder(style: .init(lineWidth: 5))
            Rectangle().strokeBorder(Color.ds.actionPrimary, style: .init(lineWidth: 6, dash: [DS.Space.inlineMd]))
            Rectangle().stroke(style: .init(lineWidth: DS.Space.inlineMd))
            Rectangle().strokeBorder(Color.ds.actionPrimary, style: .init(lineWidth: DS.Space.inlineMd))
        }
    }
}
