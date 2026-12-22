// test input (#148): the example's EmptyState shape: `Text(label)` of the type's own LocalizedStringResource member,
// and of a function's LocalizedStringResource parameter, while another file declares a `label` that is a view
import SwiftUI

struct EmptyState148: View {
    let label: LocalizedStringResource

    var body: some View {
        Text(label)
    }

    func row(label: LocalizedStringResource) -> some View {
        Text(label)
    }
}
