// test input (#148): the same shape as Inherited148.swift, with the private String `title` in the same file, where it
// can be the one meant
import SwiftUI

protocol Titled148b {}

extension Titled148b {
    var title: LocalizedStringResource { "inherited.title" }
}

private extension View {
    var title: String { "private.title" }
}

struct Card148b: View, Titled148b {
    var body: some View {
        Text(title)
    }
}
