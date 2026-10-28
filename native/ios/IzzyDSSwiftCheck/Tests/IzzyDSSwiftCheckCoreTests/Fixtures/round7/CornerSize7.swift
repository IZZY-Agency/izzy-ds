// test input: corner sizes (row J13)
import SwiftUI

struct CornerSize7: View {
    var body: some View {
        VStack {
            RoundedRectangle(cornerSize: CGSize(width: 8, height: DS.Radius.control))
            Rectangle().clipShape(.rect(cornerSize: .init(width: 0, height: 6)))
            RoundedRectangle(cornerSize: .zero)
        }
    }
}
