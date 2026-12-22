// test input (#148): `Text(label)` of a member that an extension in another file (ExtensionLabelDecl148.swift) adds
import SwiftUI

struct ExtensionLabel148: View {
    var body: some View {
        Text(label)
    }
}
