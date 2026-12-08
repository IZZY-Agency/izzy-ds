// test input: string localisation probes (review probe)
import SwiftUI
import UIKit

struct Strings: View {
    let name: String
    let key: LocalizedStringKey
    var body: some View {
        VStack {
            Text("Hello \(name)")
            Text("Hello " + name)
            Text(name.uppercased())
            Text(String(name))
            Text(key)
            Text(String(format: "%d", 3))
            Text(String(localized: "x").uppercased())
            Text(LocalizedStringKey(name))
            Text("x").accessibilityLabel(Text(name))
            Text("x").accessibilityLabel(name + "!")
            Text("x").accessibilityHint("\(name)")
            Text("x").accessibilityLabel(Text(verbatim: "v"))
            Text(.welcomeTitle)
            Text(on ? name : "x")
        }
    }
    let on = true
}

final class V: UIView {
    let label = UILabel()
    func f(on: Bool, name: String) {
        accessibilityLabel = on ? "On" : "Off"
        self.accessibilityHint = "Opens"
        accessibilityLabel = name
        label.accessibilityLabel = NSLocalizedString("x", comment: "")
        label.accessibilityLabel = "Hi" + name
    }
}
