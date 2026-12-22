import DSTokens
import SwiftUI

/// The services screen of izzy.agency: the heading and the intro, the call to book a scoping call, which opens the
/// site's contact page in the app's language (ContactPage), and the 12 services.
struct ServicesScreen: View {
    var body: some View {
        DSNavigation(title: LocalizedStringResource("capabilities.sectionLabel")) {
            ScrollView {
                VStack(alignment: .leading, spacing: DS.Space.stackMd) {
                    Text(LocalizedStringResource("services.heading1"))
                        .font(Font.ds.title)
                        .foregroundStyle(Color.ds.textDefault)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(LocalizedStringResource("services.heroDesc"))
                        .font(Font.ds.body)
                        .foregroundStyle(Color.ds.textBody)
                        .fixedSize(horizontal: false, vertical: true)
                    // it only opens a page, so it is a link to VoiceOver, as the site's `<a>`, with the Button's look
                    Link(destination: ContactPage.url) {
                        Text(LocalizedStringResource("hero.ctaPrimary"))
                            .textCase(.uppercase)
                    }
                    .buttonStyle(DSButtonStyle(variant: .primary))
                    VStack(spacing: DS.Space.stackMd) {
                        ForEach(ServicesCatalog.services) { service in
                            DSCard(num: service.num, title: service.title, subtitle: service.subtitle, page: service.page.url)
                        }
                    }
                }
                .padding(.horizontal, DS.Space.pageGutter)
                .padding(.vertical, DS.Space.stackMd)
            }
        }
    }
}
