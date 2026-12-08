// test input: unannotated raw constructors and annotated declarations
import SwiftUI
import UIKit

enum RawConstructors {
    static let brand = Color(red: 1, green: 0.5, blue: 0)
    static let legacy = UIColor(white: 0.2, alpha: 1)
    static let insets = EdgeInsets(top: DS.Space.inlineMd, leading: DS.Space.inlineMd, bottom: DS.Space.inlineMd, trailing: DS.Space.inlineMd)
    static let title = Font.system(size: 13)
    static let display = Font.custom("Inter", size: 20)
    static let gap = CGFloat(13)
    static let accent: Color? = nil
    static let surface: Color = Color.ds.surfaceRaised
    static let ink: UIColor! = UIColor(red: 0, green: 0, blue: 0, alpha: 1)
    static let count = 13
    static let w: CGFloat = 2, h = DS.Space.inlineMd
    static var sample: some View { Text("r").padding(gap).padding(w) }
}
