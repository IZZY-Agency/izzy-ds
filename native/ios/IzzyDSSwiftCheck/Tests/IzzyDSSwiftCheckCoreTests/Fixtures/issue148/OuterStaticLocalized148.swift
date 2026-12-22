// test input (#148 review 2): OuterStatic148.swift's shape, with the enclosing type's static `title` localised
import SwiftUI

let title: LocalizedStringResource = "global.title"

enum OuterLocalized148 {
    static var title: LocalizedStringResource { "outer" }

    struct Inner: View {
        var body: some View {
            Text(title)
        }
    }
}
