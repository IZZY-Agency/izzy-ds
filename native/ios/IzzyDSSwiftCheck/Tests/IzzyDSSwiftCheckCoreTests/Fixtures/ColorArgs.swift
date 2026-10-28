// test input: colour arguments
import SwiftUI

struct ColorArgs: View {
    var body: some View {
        VStack {
            Text("a").foregroundStyle(Color(red: 1, green: 0, blue: 0))
            Text("b").background(.thinMaterial)
        }
    }
}
