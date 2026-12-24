package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsButton
import agency.izzy.ds.example.ui.components.DsButtonVariant
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsInteractionState
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.kit.rememberDsInteraction
import agency.izzy.ds.tokens.DsMatrix
import agency.izzy.ds.tokens.DsSpace
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

// specs/components/button.md: the primary is the newsletter's "SUBSCRIBE", the secondary the site's "Book a Scoping
// Call" (hero.ctaPrimary), as the SwiftUI example shows them.

@Composable
private fun Primary(state: DsInteractionState? = null, enabled: Boolean = true, loading: Boolean = false) {
    DsButton(
        text = stringResource(R.string.newsletter_subscribe),
        onClick = {},
        enabled = enabled,
        loading = loading,
        interactionSource = state?.let { rememberDsInteraction(it) },
    )
}

@Composable
private fun Secondary(state: DsInteractionState? = null) {
    DsButton(
        text = stringResource(R.string.cta_book_scoping_call),
        onClick = {},
        variant = DsButtonVariant.Secondary,
        interactionSource = state?.let { rememberDsInteraction(it) },
    )
}

@DsMatrix
@DsState("Button", "default")
@Composable
private fun ButtonDefault() = Specimen {
    Column(verticalArrangement = Arrangement.spacedBy(DsSpace.inlineMd)) {
        Primary()
        Secondary()
    }
}

@DsMatrix
@DsState("Button", "hover")
@Composable
private fun ButtonHover() = Specimen { Primary(DsInteractionState.Hovered) }

@DsMatrix
@DsState("Button", "hover-secondary")
@Composable
private fun ButtonHoverSecondary() = Specimen { Secondary(DsInteractionState.Hovered) }

@DsMatrix
@DsState("Button", "focus")
@Composable
private fun ButtonFocus() = Specimen { Primary(DsInteractionState.Focused) }

@DsMatrix
@DsState("Button", "focus-secondary")
@Composable
private fun ButtonFocusSecondary() = Specimen { Secondary(DsInteractionState.Focused) }

@DsMatrix
@DsState("Button", "pressed")
@Composable
private fun ButtonPressed() = Specimen { Primary(DsInteractionState.Pressed) }

@DsMatrix
@DsState("Button", "disabled")
@Composable
private fun ButtonDisabled() = Specimen { Primary(enabled = false) }

@DsMatrix
@DsState("Button", "loading")
@Composable
private fun ButtonLoading() = Specimen { Primary(loading = true) }

internal val buttonEntries = listOf(
    DsGalleryEntry("Button", "default") { ButtonDefault() },
    DsGalleryEntry("Button", "hover") { ButtonHover() },
    DsGalleryEntry("Button", "hover-secondary") { ButtonHoverSecondary() },
    DsGalleryEntry("Button", "focus") { ButtonFocus() },
    DsGalleryEntry("Button", "focus-secondary") { ButtonFocusSecondary() },
    DsGalleryEntry("Button", "pressed") { ButtonPressed() },
    DsGalleryEntry("Button", "disabled") { ButtonDisabled() },
    DsGalleryEntry("Button", "loading") { ButtonLoading() },
)
