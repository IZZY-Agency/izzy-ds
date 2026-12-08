// test input: verbatim and unlocalised Text
import SwiftUI

struct TextRules: View {
    let name: String

    var body: some View {
        VStack {
            Text(verbatim: "x")
            Text(name)
        }
    }
}
