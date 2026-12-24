package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsTopBar
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsInteractionState
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.kit.rememberDsInteraction
import agency.izzy.ds.tokens.DsMatrix
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource

// specs/components/navigation.md: the bar with the screen's title and the language switch on the app's language.

@Composable
private fun Bar(state: DsInteractionState? = null) {
    val language = if (LocalConfiguration.current.locales[0].language == "fr") "fr" else "en"
    DsTopBar(
        title = stringResource(R.string.capabilities_section_label),
        language = language,
        onLanguageChange = {},
        focusedLanguage = state?.let { rememberDsInteraction(it) },
    )
}

@DsMatrix
@DsState("Navigation", "default")
@Composable
private fun NavigationDefault() = Specimen { Bar() }

@DsMatrix
@DsState("Navigation", "focus")
@Composable
private fun NavigationFocus() = Specimen { Bar(DsInteractionState.Focused) }

internal val navigationEntries = listOf(
    DsGalleryEntry("Navigation", "default") { NavigationDefault() },
    DsGalleryEntry("Navigation", "focus") { NavigationFocus() },
)
