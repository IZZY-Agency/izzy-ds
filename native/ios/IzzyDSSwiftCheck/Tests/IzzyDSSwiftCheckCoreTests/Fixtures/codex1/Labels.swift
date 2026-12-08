// test input: the independent review of PR #91, finding S07
import SwiftUI

struct Labels: View {
    let muted: Bool
    let loud: Bool
    let name: String

    var body: some View {
        VStack {
            Image(systemName: "speaker").accessibilityLabel(muted ? Text("Unmute") : Text("Mute"))
            Image(systemName: "speaker").accessibilityHint(muted ? Text("Unmutes") : loud ? Text("Mutes") : Text("Lowers"))
            Image(systemName: "speaker").accessibilityLabel(muted ? Text(verbatim: name) : Text("Mute"))
            Image(systemName: "speaker").accessibilityLabel(muted ? Text(name) : Text("Mute"))
            Image(systemName: "speaker").accessibilityLabel(muted ? name : "Mute")
        }
    }
}
