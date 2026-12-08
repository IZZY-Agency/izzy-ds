// test input: a function parameter feeding .padding
import SwiftUI

struct ParameterUse {
    func card(gap: CGFloat) -> some View {
        Text("a").padding(gap)
    }
}
