// test input: iOS 27 corner geometry (round 6 addendum 2)
import SwiftUI

struct Corners: View {
    let insets: RectangleCornerInsets = .init(topLeading: CGSize(width: 6, height: 6), topTrailing: .zero, bottomLeading: .zero, bottomTrailing: .zero)
    let shape = RoundedRectangularShapeCorners(topLeading: 12, topTrailing: .concentric, bottomLeading: 0, bottomTrailing: .fixed(DS.Radius.control))
    let all = RoundedRectangularShapeCorners(all: 10)
    let soft = RoundedRectangularShapeCorners.concentric(minimum: 4)
    let inset = EdgeInsets().inset(by: .init(topLeading: .init(width: DS.Radius.control, height: 3), topTrailing: .zero, bottomLeading: .zero, bottomTrailing: CGSize.zero))
    var body: some View {
        VStack {
            ConcentricRectangle(topLeadingCorner: 8, topTrailingCorner: .concentric)
            ConcentricRectangle(corners: .concentric(minimum: .fixed(DS.Radius.control)))
            Rectangle().clipShape(.rect(uniformTopCorners: 5, uniformBottomCorners: .concentric))
        }
    }
}
