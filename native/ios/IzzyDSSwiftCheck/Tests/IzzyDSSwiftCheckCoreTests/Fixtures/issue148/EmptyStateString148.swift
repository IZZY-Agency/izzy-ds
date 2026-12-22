// test input (#148): the same shapes as EmptyState148.swift, truly unlocalised: the member and the parameter are Strings
import SwiftUI

struct EmptyStateString148: View {
    let label: String

    var body: some View {
        Text(label)
    }

    func row(label: String) -> some View {
        Text(label)
    }
}
