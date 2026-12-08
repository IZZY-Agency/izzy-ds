// test input: accessibility label strings
import SwiftUI
import UIKit

struct CloseButton: View {
    let label: String
    let on: Bool

    var body: some View {
        VStack {
            Image(systemName: "xmark")
                .accessibilityLabel("Close")
                .accessibilityHint(on ? "Closes" : "Opens")
            Image(systemName: "xmark")
                .accessibilityLabel(label)
        }
    }
}

final class CloseView: UIView {
    func configure(view: UIView) {
        view.accessibilityLabel = "Close"
    }
}
