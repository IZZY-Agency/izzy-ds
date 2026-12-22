// test input (#148 review 2): a localised global `title` beside a String static `title` of the enclosing type, which
// the nested view reads
import SwiftUI

let title: LocalizedStringResource = "global.title"

enum Outer148 {
    static var title: String { "outer" }

    struct Inner: View {
        var body: some View {
            Text(title)
        }
    }
}
