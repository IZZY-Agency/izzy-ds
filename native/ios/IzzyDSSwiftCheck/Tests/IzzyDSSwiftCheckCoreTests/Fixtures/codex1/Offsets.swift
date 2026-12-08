// test input: the independent review of PR #91, finding S04
import SwiftUI

struct Offsets: View {
    let open: Bool
    let drag: CGFloat
    let shift = CGSize(width: DS.Space.inlineMd, height: 0)
    let rawShift = CGSize(width: 13, height: 0)

    var body: some View {
        VStack {
            Text("Title").offset(CGSize(width: DS.Space.inlineMd, height: 0))
            Text("Title").offset(.init(width: DS.Space.inlineMd, height: drag))
            Text("Title").offset(open ? CGSize(width: DS.Space.inlineMd, height: 0) : .zero)
            Text("Title").offset(shift)
            Rectangle().offset(CGPoint(x: DS.Space.inlineMd, y: 0))
            Rectangle().offset(.init(x: DS.Space.inlineMd, y: drag))
            Text("Title").offset(CGSize(width: 13, height: 0))
            Text("Title").offset(.init(width: DS.Space.inlineMd, height: 7))
            Rectangle().offset(CGPoint(x: 5, y: 0))
            Text("Title").offset(rawShift)
            Text("Title").offset(open ? CGSize(width: 9, height: 0) : .zero)
        }
    }
}
