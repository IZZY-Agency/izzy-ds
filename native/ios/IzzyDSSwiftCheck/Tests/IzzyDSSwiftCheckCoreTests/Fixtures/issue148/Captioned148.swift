// test input (#148 review 2): a localised global `title` beside a String `title` the view may inherit from a protocol
// extension
import SwiftUI

let title: LocalizedStringResource = "global.title"

protocol Captioned148 {}

extension Captioned148 {
    var title: String { "caption" }
}

struct Caption148: View, Captioned148 {
    var body: some View {
        Text(title)
    }
}
