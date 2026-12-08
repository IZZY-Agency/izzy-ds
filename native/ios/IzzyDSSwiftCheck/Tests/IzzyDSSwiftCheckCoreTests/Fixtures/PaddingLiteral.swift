// test input: .padding arguments
import SwiftUI

struct PaddingLiteral: View {
    var body: some View {
        VStack {
            Text("a").padding(13)
            Text("b").padding(DS.Space.inlineMd)
            Text("c").padding(.horizontal)
            Text("d").padding()
            Text("e").padding(.horizontal, 13)
        }
    }
}
