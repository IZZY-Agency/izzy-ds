package agency.izzy.ds.example.ui.services

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsButton
import agency.izzy.ds.example.ui.components.DsCard
import agency.izzy.ds.example.ui.components.DsTopBar
import agency.izzy.ds.example.ui.openPage
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.core.os.LocaleListCompat

/**
 * The site's services page as an app screen: the bar with the language switch, the page's heading and introduction, one
 * [DsCard] per service of [serviceCatalog], and the call to action, which opens the site's contact page in the app's
 * language. The switch sets the app's own locale, and the activity comes back in it.
 */
@Composable
fun ServicesScreen(modifier: Modifier = Modifier) {
    val language = if (LocalConfiguration.current.locales[0].language == "fr") "fr" else "en"
    val uriHandler = LocalUriHandler.current
    Scaffold(
        modifier = modifier,
        topBar = {
            DsTopBar(
                title = stringResource(R.string.capabilities_section_label),
                language = language,
                onLanguageChange = { AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(it)) },
            )
        },
        containerColor = DsColor.surfacePage,
        contentColor = DsColor.textBody,
    ) { bars ->
        val gutter = Modifier.padding(horizontal = DsSpace.pageGutter)
        LazyColumn(
            modifier = Modifier.fillMaxSize().testTag("services.list"),
            // the bars' insets are inside the list, so its content scrolls under them and stops clear of them
            contentPadding = bars,
            verticalArrangement = Arrangement.spacedBy(DsSpace.stackMd),
        ) {
            item {
                Text(
                    text = stringResource(R.string.services_heading),
                    modifier = gutter.padding(top = DsSpace.stackXl).semantics { heading() },
                    color = DsColor.textDefault,
                    style = DsTypography.title,
                )
            }
            item {
                Text(
                    text = stringResource(R.string.services_intro),
                    modifier = gutter,
                    color = DsColor.textBody,
                    style = DsTypography.body,
                )
            }
            items(serviceCatalog, key = { it.title }) { service ->
                DsCard(
                    num = stringResource(service.num),
                    title = stringResource(service.title),
                    subtitle = stringResource(service.subtitle),
                    page = service.page(language),
                    modifier = gutter.fillMaxWidth().testTag("services.card"),
                )
            }
            item {
                DsButton(
                    text = stringResource(R.string.cta_book_scoping_call),
                    onClick = { uriHandler.openPage(contactUrl(language)) },
                    modifier = gutter.padding(bottom = DsSpace.stackXl),
                )
            }
        }
    }
}
