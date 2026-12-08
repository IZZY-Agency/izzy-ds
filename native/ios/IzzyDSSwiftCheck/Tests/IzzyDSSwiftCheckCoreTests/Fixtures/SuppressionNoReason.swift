// test input: a SwiftLint suppression with only SwiftLint's own comment after the rule
import SwiftUI

struct LegacyCard: View {
    var body: some View {
        // swiftlint:disable:next izzy_ds_raw_padding - legacy
        Text("a").padding(13)
    }
}
