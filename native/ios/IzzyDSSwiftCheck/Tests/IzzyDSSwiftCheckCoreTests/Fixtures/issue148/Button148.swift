// test input (#148): the example's Button shape: the button's `label` is a LocalizedStringResource, and its private
// style body in the same file has a `label` that is a view
import SwiftUI

struct Button148: View {
    let label: LocalizedStringResource
    var isLoading = false

    var body: some View {
        Button {} label: {
            Text(isLoading ? LocalizedStringResource("contactPage.formSending") : label)
        }
    }
}

private struct Button148Body: View {
    let configuration: ButtonStyleConfiguration

    private var label: some View { configuration.label }

    var body: some View { label }
}
