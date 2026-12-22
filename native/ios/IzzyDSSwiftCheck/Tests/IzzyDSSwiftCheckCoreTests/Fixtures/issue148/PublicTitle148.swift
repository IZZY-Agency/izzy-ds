// test input (#148): the same extension of View as PrivateTitle148.swift, but internal, so every view in the module
// has this String `title` and Inherited148.swift's `Text(title)` may show it
import SwiftUI

extension View {
    var title: String { "internal.title" }
}
