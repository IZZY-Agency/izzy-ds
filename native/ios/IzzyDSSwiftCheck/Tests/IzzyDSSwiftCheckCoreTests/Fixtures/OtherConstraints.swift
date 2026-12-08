// test input: radius, shadow, grid, spacer and tracking arguments
import SwiftUI

struct OtherConstraints: View {
    var body: some View {
        VStack {
            Text("a").cornerRadius(8)
            Text("b").shadow(radius: 4)
            Grid(horizontalSpacing: 8) {
                Text("c")
            }
            Spacer(minLength: 8)
            Text("d").tracking(1)
            Spacer()
        }
    }
}
