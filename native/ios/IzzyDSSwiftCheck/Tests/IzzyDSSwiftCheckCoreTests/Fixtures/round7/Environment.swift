// test input: typed @Environment properties (row J2)
import SwiftUI

@Observable final class AppTheme { var fade: Double = 0.4 }
struct ThemeValues { var slide: Double = 0.3 }

extension EnvironmentValues {
    @Entry var theme: ThemeValues = ThemeValues()
}

struct Themed: View {
    @Environment(AppTheme.self) private var app
    @Environment(\.theme) private var theme
    let on: Bool
    var body: some View {
        Text("t")
            .animation(.easeIn(duration: app.fade), value: on)
            .animation(.easeOut(duration: theme.slide), value: on)
    }
}
