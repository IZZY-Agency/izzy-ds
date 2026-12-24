package agency.izzy.ds.example.ui.services

/** The site's contact page in the app's language: French for French, English otherwise (the pseudo-locales included). */
fun contactUrl(language: String): String =
    if (language == "fr") "https://izzy.agency/fr/contactez-nous/" else "https://izzy.agency/en/contact/"
