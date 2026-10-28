// test input: .frame arguments
import SwiftUI

struct FrameSizes: View {
    var body: some View {
        VStack {
            Text("a").frame(maxWidth: .infinity)
            Text("b").frame(width: 30)
        }
    }
}
