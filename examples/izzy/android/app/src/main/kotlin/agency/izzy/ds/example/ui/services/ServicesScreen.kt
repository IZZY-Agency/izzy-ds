package agency.izzy.ds.example.ui.services

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsButton
import agency.izzy.ds.example.ui.components.DsCard
import agency.izzy.ds.example.ui.components.DsTopBar
import agency.izzy.ds.example.ui.openPage
import agency.izzy.ds.example.ui.theme.KeepFocusClear
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.collectionInfo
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
        val direction = LocalLayoutDirection.current
        val room = PaddingValues(
            start = bars.calculateStartPadding(direction) + DsSpace.pageGutter,
            top = bars.calculateTopPadding() + DsSpace.stackXl,
            end = bars.calculateEndPadding(direction) + DsSpace.pageGutter,
            bottom = bars.calculateBottomPadding() + DsSpace.stackXl,
        )
        KeepFocusClear(bars, room = DsSpace.stackXs) {
            // Not a lazy list: that composes only what is near the viewport, and where the introduction fills the screen the
            // keyboard would find no link to go to.
            Column(
                // the bars' insets are inside the scroller, so its content scrolls under them and stops clear of them
                modifier = Modifier.fillMaxSize().testTag("services.list").verticalScroll(rememberScrollState()).padding(room),
                verticalArrangement = Arrangement.spacedBy(DsSpace.stackMd),
            ) {
                Text(
                    text = stringResource(R.string.services_heading),
                    modifier = Modifier.semantics { heading() },
                    color = DsColor.textDefault,
                    style = DsTypography.title,
                )
                Text(
                    text = stringResource(R.string.services_intro),
                    color = DsColor.textBody,
                    style = DsTypography.body,
                )
                Column(
                    modifier = Modifier.semantics { collectionInfo = CollectionInfo(rowCount = serviceCatalog.size, columnCount = 1) },
                    verticalArrangement = Arrangement.spacedBy(DsSpace.stackMd),
                ) {
                    for (service in serviceCatalog) {
                        DsCard(
                            num = stringResource(service.num),
                            title = stringResource(service.title),
                            subtitle = stringResource(service.subtitle),
                            page = service.page(language),
                            modifier = Modifier.fillMaxWidth().testTag("services.card"),
                        )
                    }
                }
                DsButton(
                    text = stringResource(R.string.cta_book_scoping_call),
                    onClick = { uriHandler.openPage(contactUrl(language)) },
                )
            }
        }
    }
}
