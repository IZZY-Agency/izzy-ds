package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsTextField
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsInteractionState
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.kit.rememberDsInteraction
import agency.izzy.ds.tokens.DsMatrix
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

// specs/components/text-field.md: the newsletter's email field, empty, with its placeholder and note. No state shows
// the error look yet (issue #155 adds an `error` state to the spec).

@Composable
private fun EmailField(state: DsInteractionState? = null) {
    DsTextField(
        state = rememberTextFieldState(),
        label = stringResource(R.string.newsletter_email_label),
        placeholder = stringResource(R.string.newsletter_email_placeholder),
        supportingText = stringResource(R.string.newsletter_note),
        interactionSource = state?.let { rememberDsInteraction(it) },
    )
}

@DsMatrix
@DsState("TextField", "default")
@Composable
private fun TextFieldDefault() = Specimen { EmailField() }

@DsMatrix
@DsState("TextField", "focus")
@Composable
private fun TextFieldFocus() = Specimen { EmailField(DsInteractionState.Focused) }

internal val textFieldEntries = listOf(
    DsGalleryEntry("TextField", "default") { TextFieldDefault() },
    DsGalleryEntry("TextField", "focus") { TextFieldFocus() },
)
