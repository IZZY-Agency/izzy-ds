// test input: a raw CGFloat constant feeding .padding
import SwiftUI

struct RawLocal: View {
    let gap: CGFloat = 13

    var body: some View {
        Text("a").padding(gap)
    }
}
