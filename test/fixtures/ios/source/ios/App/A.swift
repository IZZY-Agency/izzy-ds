// test input: a screen with a raw padding that the checker and SwiftLint both flag on line 6.
import SwiftUI

struct AScreen: View {
    var body: some View {
        Text("b").padding(13)
    }
}
