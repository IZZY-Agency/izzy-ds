// test input: scope-first name resolution (row F12)
import SwiftUI

struct Theme { var spacing: CGFloat = DS.Space.inlineMd }

struct Loose: View { var spacing: CGFloat = 13; var body: some View { Text("l").padding(spacing) } }

struct Scoped: View {
    let theme: Theme
    var spacing: CGFloat { theme.spacing }
    var nested: CGFloat { self.theme.spacing }
    var body: some View {
        VStack {
            Text("a").padding(spacing)
            Text("b").padding(nested)
        }
    }
}

struct Shadowed: View {
    let gap: CGFloat
    var body: some View {
        let gap = 13.0
        return Text("c").padding(gap)
    }
}
