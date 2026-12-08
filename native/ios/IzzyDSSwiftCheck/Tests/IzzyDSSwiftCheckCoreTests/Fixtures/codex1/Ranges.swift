// test input: the independent review of PR #91, finding S18 (a range of literals stays a raw argument)
import SwiftUI

struct Ranges: View {
    var body: some View { Text("Title").frame(width: CGFloat.random(in: 280...400)) }
}
