// test input: the independent review of PR #91, finding S02
import SwiftUI

struct Shadowing: View {
    let compact: Bool
    let measured: CGFloat?
    let rows: [CGFloat]

    func card() -> some View {
        let gap: CGFloat = 13
        if gap > 0 {
            let gap = DS.Space.inlineMd
            return Text("Title").padding(gap)
        }
        return Text("Title").padding(0)
    }

    var body: some View {
        let inset: CGFloat = 11
        return VStack {
            ForEach(rows, id: \.self) { inset in
                Text("Title").padding(inset)
            }
            if let inset = measured {
                Text("Title").padding(inset)
            } else {
                Text("Title").padding(inset)
            }
            Text("Title").padding(inset)
        }
    }
}
