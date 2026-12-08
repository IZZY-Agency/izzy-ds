// test input: the independent review of PR #91, finding S03
import SwiftUI

struct ColorChains: View {
    let ink: Color = Color.ds.textDefault.opacity(DS.Opacity.muted)
    let faded: Color = Color.ds.textDefault.opacity(0.5)
    var rim: Color? { Color.ds.actionPrimary.opacity(DS.Opacity.muted) }
    var stops: [Color] { [Color.ds.surfaceRaised.opacity(DS.Opacity.muted)] }

    var body: some View {
        VStack {
            Text("Title")
                .shadow(color: Color.ds.textDefault.opacity(DS.Opacity.muted), radius: 0)
            Text("Title")
                .shadow(color: ink.opacity(DS.Opacity.muted), radius: 0)
            Text("Title")
                .shadow(color: ink, radius: 0)
            Text("Title")
                .shadow(color: Color.ds.textDefault.opacity(0.5), radius: 0)
            Text("Title")
                .shadow(color: faded, radius: 0)
        }
    }
}
