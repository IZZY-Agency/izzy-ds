import Foundation

/// One service of izzy.agency: its number on the site, its title and its subtitle.
struct Service: Identifiable, Sendable {
    let num: Int
    let title: LocalizedStringResource
    let subtitle: LocalizedStringResource

    var id: Int { num }
}

/// The services the screen lists: the curated 12 of izzy.agency (IZZY, 2026-10-28), with the site's own numbers. Each
/// key is written out, so Xcode's string extraction sees it.
enum ServicesCatalog {
    static let services: [Service] = [
        Service(num: 1, title: LocalizedStringResource("service.001.title"), subtitle: LocalizedStringResource("service.001.subtitle")),
        Service(num: 2, title: LocalizedStringResource("service.002.title"), subtitle: LocalizedStringResource("service.002.subtitle")),
        Service(num: 3, title: LocalizedStringResource("service.003.title"), subtitle: LocalizedStringResource("service.003.subtitle")),
        Service(num: 4, title: LocalizedStringResource("service.004.title"), subtitle: LocalizedStringResource("service.004.subtitle")),
        Service(num: 5, title: LocalizedStringResource("service.005.title"), subtitle: LocalizedStringResource("service.005.subtitle")),
        Service(num: 6, title: LocalizedStringResource("service.006.title"), subtitle: LocalizedStringResource("service.006.subtitle")),
        Service(num: 7, title: LocalizedStringResource("service.007.title"), subtitle: LocalizedStringResource("service.007.subtitle")),
        Service(num: 8, title: LocalizedStringResource("service.008.title"), subtitle: LocalizedStringResource("service.008.subtitle")),
        Service(num: 9, title: LocalizedStringResource("service.009.title"), subtitle: LocalizedStringResource("service.009.subtitle")),
        Service(num: 12, title: LocalizedStringResource("service.012.title"), subtitle: LocalizedStringResource("service.012.subtitle")),
        Service(num: 14, title: LocalizedStringResource("service.014.title"), subtitle: LocalizedStringResource("service.014.subtitle")),
        Service(num: 16, title: LocalizedStringResource("service.016.title"), subtitle: LocalizedStringResource("service.016.subtitle")),
    ]
}
