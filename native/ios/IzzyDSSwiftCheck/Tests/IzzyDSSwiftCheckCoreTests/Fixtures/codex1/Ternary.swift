// test input: the independent review of PR #91, finding S01
import SwiftUI

struct TernaryElse: View {
    let compact: Bool
    let wide: Bool
    let inset: CGFloat

    var body: some View {
        GeometryReader { proxy in
            Text("Title")
                .frame(width: compact ? DS.Space.inlineMd : proxy.size.width / 2)
            Text("Title")
                .frame(width: compact ? DS.Space.inlineMd : wide ? 0 : proxy.size.width / 3 * 2)
            Text("Title")
                .padding(compact ? DS.Space.inlineMd : inset + DS.Space.inlineMd)
            Text("Title")
                .frame(width: compact ? DS.Space.inlineMd : proxy.size.width - 24)
            Text("Title")
                .frame(width: compact ? 24 : proxy.size.width / 2)
        }
    }

    var half: CGFloat { compact ? DS.Space.inlineMd : inset / 2 }
}
