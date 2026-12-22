// test input (#148): `title` declared private or fileprivate in this file only, where Inherited148.swift can't see it:
// a String in a private extension of View, a fileprivate global and a member of another type
import SwiftUI

private extension View {
    var title: String { "private.title" }
}

fileprivate let title = "fileprivate.title"

struct OtherTitle148 {
    var title: String { "other.title" }
}
