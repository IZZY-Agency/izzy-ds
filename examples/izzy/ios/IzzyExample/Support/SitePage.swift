import Foundation

/// A page of izzy.agency in both of the site's languages; `url` is the one in the language the app runs in: French,
/// else English, as `ContactPage` picks.
struct SitePage: Sendable {
    let en: String
    let fr: String

    var url: URL {
        let french = Bundle.main.preferredLocalizations.first == "fr"
        return URL(string: french ? fr : en)!
    }
}
