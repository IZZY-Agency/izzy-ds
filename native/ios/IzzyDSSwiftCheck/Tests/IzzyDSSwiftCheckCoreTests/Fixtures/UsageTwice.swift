// test input: one registry symbol used twice
import SwiftUI

struct UsageTwice: View {
    var body: some View {
        VStack {
            Text("a").foregroundStyle(Color.ds.textDefault)
            Text("b").foregroundStyle(Color.ds.textDefault)
                .padding(DS.Space.inlineMd)
        }
    }
}
