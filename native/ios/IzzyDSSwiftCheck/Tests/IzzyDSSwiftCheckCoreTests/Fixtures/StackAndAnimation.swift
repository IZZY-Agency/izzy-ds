// test input: stack spacing and animation duration
import SwiftUI

struct StackAndAnimation: View {
    let v: Bool

    var body: some View {
        VStack(spacing: 8) {
            Text("a")
        }
        .animation(.easeOut(duration: 0.2), value: v)
    }
}
