// test input (#148 review 2): Captioned148.swift's shape, with the extension's `title` localised
import SwiftUI

let title: LocalizedStringResource = "global.title"

protocol CaptionedLocalized148 {}

extension CaptionedLocalized148 {
    var title: LocalizedStringResource { "caption" }
}

struct CaptionLocalized148: View, CaptionedLocalized148 {
    var body: some View {
        Text(title)
    }
}
