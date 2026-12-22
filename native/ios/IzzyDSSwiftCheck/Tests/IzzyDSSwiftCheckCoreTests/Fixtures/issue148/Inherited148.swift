// test input (#148): `Text(title)` of a member inherited through a protocol extension, so the checker finds no
// declaration in scope and judges `title` by every declaration that can be the one meant
import SwiftUI

protocol Titled148 {}

extension Titled148 {
    var title: LocalizedStringResource { "inherited.title" }
}

struct Card148: View, Titled148 {
    var body: some View {
        Text(title)
    }
}
