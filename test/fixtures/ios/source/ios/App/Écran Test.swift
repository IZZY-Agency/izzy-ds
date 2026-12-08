// test input: a file name with a space and a non-ASCII letter; a verbatim Text on line 6.
import SwiftUI

struct EcranTest: View {
    var body: some View {
        Text(verbatim: "x")
    }
}
