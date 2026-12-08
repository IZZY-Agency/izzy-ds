// test input: RectangleCornerRadii (round 6 addendum)
import SwiftUI

struct CornerRadii: View {
    let radii: RectangleCornerRadii = .init(topLeading: 12, bottomTrailing: DS.Radius.control)
    var body: some View {
        VStack {
            UnevenRoundedRectangle(cornerRadii: RectangleCornerRadii(topLeading: 8, bottomLeading: 0, topTrailing: DS.Radius.control))
            UnevenRoundedRectangle(cornerRadii: .init(bottomTrailing: 6))
            Rectangle().clipShape(.rect(cornerRadii: RectangleCornerRadii(topLeading: DS.Radius.control)))
            UnevenRoundedRectangle(cornerRadii: radii)
        }
    }
}
