// test input: a reason on a disable comment's own line belongs to that comment only
import SwiftUI

struct LegacyRows: View {
    var body: some View {
        VStack {
            Text("a").padding(13) // swiftlint:disable:this izzy_ds_raw_padding // izzy-ds: test input: first row
            Text("b").padding(13) // swiftlint:disable:this izzy_ds_raw_padding
        }
    }
}
