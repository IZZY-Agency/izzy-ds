// test input: the contract screen
import SwiftUI

struct ContractScreen: View {
    let name: String
    private let accent = Color(red: 1, green: 0.5, blue: 0)

    var body: some View {
        VStack(spacing: DS.Space.inlineMd) {
            Text("contract.title")
                .foregroundStyle(Color.ds.textDefault)
                .padding(13)
            Text(name)
            // izzy-ds: test input: contract reason
            // swiftlint:disable:next izzy_ds_text_verbatim
            Text(verbatim: "contract")
        }
        .accessibilityLabel(name)
    }
}

enum ContractStates {
    static let component = "Contract"
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState(component, "default") { ContractScreen(name: "a") },
    ]
}
