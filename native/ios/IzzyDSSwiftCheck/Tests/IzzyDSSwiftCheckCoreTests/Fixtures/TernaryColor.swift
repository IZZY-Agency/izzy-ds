// test input: a ternary between two registry colours
import SwiftUI

struct TernaryColor: View {
    let on: Bool

    var body: some View {
        let s: Color = on ? Color.ds.actionPrimary : Color.ds.surfaceRaised
        return Text("a").foregroundStyle(s)
    }
}
