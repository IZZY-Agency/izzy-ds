// test input: localised Text forms
import SwiftUI

struct TextLocalized: View {
    let n: Int

    var body: some View {
        VStack {
            Text(String(localized: "k"))
            Text("services.heading1")
            Text(n, format: .number)
            Text(Image(systemName: "star"))
            Text(n > 0 ? "some" : "none")
        }
    }
}
