import Foundation

/// izzy.agency's contact page in the language the app runs in: French, else English (ios/copy-sources.json, links.cta).
enum ContactPage {
    static var url: URL {
        let french = Bundle.main.preferredLocalizations.first == "fr"
        return URL(string: french ? "https://izzy.agency/fr/contactez-nous/" : "https://izzy.agency/en/contact/")!
    }
}
