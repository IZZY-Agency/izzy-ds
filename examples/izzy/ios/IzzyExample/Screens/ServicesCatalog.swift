import Foundation

/// One service of izzy.agency: its number on the site, its title, its subtitle and its page.
struct Service: Identifiable, Sendable {
    let num: Int
    let title: LocalizedStringResource
    let subtitle: LocalizedStringResource
    let page: SitePage

    var id: Int { num }
}

/// The services the screen lists: the curated 12 of izzy.agency (IZZY, 2026-10-28), with the site's own numbers. Each
/// key is written out, so Xcode's string extraction sees it. Each page is the site's, as the web card links it:
/// `https://izzy.agency/<locale>/services/<the service's slug in that locale>/` (ios/copy-sources.json, `links`).
enum ServicesCatalog {
    static let services: [Service] = [
        Service(
            num: 1, title: LocalizedStringResource("service.001.title"), subtitle: LocalizedStringResource("service.001.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/ai-training/", fr: "https://izzy.agency/fr/services/formation-ia/")
        ),
        Service(
            num: 2, title: LocalizedStringResource("service.002.title"), subtitle: LocalizedStringResource("service.002.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/agent-readiness-audit/", fr: "https://izzy.agency/fr/services/agent-readiness-audit/")
        ),
        Service(
            num: 3, title: LocalizedStringResource("service.003.title"), subtitle: LocalizedStringResource("service.003.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/ai-security/", fr: "https://izzy.agency/fr/services/ai-security/")
        ),
        Service(
            num: 4, title: LocalizedStringResource("service.004.title"), subtitle: LocalizedStringResource("service.004.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/automatisation-ia-n8n/", fr: "https://izzy.agency/fr/services/automatisation-ia-n8n/")
        ),
        Service(
            num: 5, title: LocalizedStringResource("service.005.title"), subtitle: LocalizedStringResource("service.005.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/ai-visibility-audit/", fr: "https://izzy.agency/fr/services/ai-visibility-audit/")
        ),
        Service(
            num: 6, title: LocalizedStringResource("service.006.title"), subtitle: LocalizedStringResource("service.006.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/ai-integration/", fr: "https://izzy.agency/fr/services/ai-integration/")
        ),
        Service(
            num: 7, title: LocalizedStringResource("service.007.title"), subtitle: LocalizedStringResource("service.007.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/product-engineering/", fr: "https://izzy.agency/fr/services/product-engineering/")
        ),
        Service(
            num: 8, title: LocalizedStringResource("service.008.title"), subtitle: LocalizedStringResource("service.008.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/rescue-scale/", fr: "https://izzy.agency/fr/services/rescue-scale/")
        ),
        Service(
            num: 9, title: LocalizedStringResource("service.009.title"), subtitle: LocalizedStringResource("service.009.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/product-design/", fr: "https://izzy.agency/fr/services/product-design/")
        ),
        Service(
            num: 12, title: LocalizedStringResource("service.012.title"), subtitle: LocalizedStringResource("service.012.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/fractional-cto/", fr: "https://izzy.agency/fr/services/fractional-cto/")
        ),
        Service(
            num: 14, title: LocalizedStringResource("service.014.title"), subtitle: LocalizedStringResource("service.014.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/branding/", fr: "https://izzy.agency/fr/services/branding/")
        ),
        Service(
            num: 16, title: LocalizedStringResource("service.016.title"), subtitle: LocalizedStringResource("service.016.subtitle"),
            page: SitePage(en: "https://izzy.agency/en/services/long-term-support/", fr: "https://izzy.agency/fr/services/long-term-support/")
        ),
    ]
}
