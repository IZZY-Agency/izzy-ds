package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.ui.components.DsCard
import agency.izzy.ds.example.ui.services.currentPage
import agency.izzy.ds.example.ui.services.serviceCatalog
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsInteractionState
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.kit.rememberDsInteraction
import agency.izzy.ds.tokens.DsMatrix
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

// specs/components/card.md: the first service of the curated list, linking to its page in the app's language.

@Composable
private fun FirstService(state: DsInteractionState? = null) {
    val service = serviceCatalog.first()
    DsCard(
        num = stringResource(service.num),
        title = stringResource(service.title),
        subtitle = stringResource(service.subtitle),
        page = service.currentPage(),
        interactionSource = state?.let { rememberDsInteraction(it) },
    )
}

@DsMatrix
@DsState("Card", "default")
@Composable
private fun CardDefault() = Specimen { FirstService() }

@DsMatrix
@DsState("Card", "hover")
@Composable
private fun CardHover() = Specimen { FirstService(DsInteractionState.Hovered) }

internal val cardEntries = listOf(
    DsGalleryEntry("Card", "default") { CardDefault() },
    DsGalleryEntry("Card", "hover") { CardHover() },
)
