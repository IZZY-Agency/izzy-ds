// test input: a SwiftLint suppression with a reason comment on the line above
import SwiftUI

struct LegacyScreen: View {
    var body: some View {
        // izzy-ds: test input: legacy screen
        // swiftlint:disable:next izzy_ds_raw_padding
        Text("a").padding(13)
    }
}
