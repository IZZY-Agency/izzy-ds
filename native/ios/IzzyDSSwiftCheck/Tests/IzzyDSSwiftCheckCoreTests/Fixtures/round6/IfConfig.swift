// test input: a global inside a file-level #if (row H5)
import SwiftUI

#if DEBUG
let gutter6: CGFloat = DS.Space.inlineMd
#endif

struct Other6 { let gutter6: CGFloat = 13 }

struct Plain6: View {
    var body: some View { Text("b").padding(gutter6) }
}
