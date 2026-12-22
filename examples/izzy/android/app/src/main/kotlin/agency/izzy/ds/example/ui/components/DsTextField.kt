package agency.izzy.ds.example.ui.components

import agency.izzy.ds.example.ui.theme.dsFocusRing
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsFocus
import agency.izzy.ds.tokens.DsLetterSpacing
import agency.izzy.ds.tokens.DsMotion
import agency.izzy.ds.tokens.DsRadius
import agency.izzy.ds.tokens.DsSize
import agency.izzy.ds.tokens.DsTypography
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldLabelPosition
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.intl.Locale
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.toUpperCase

/**
 * A labelled single-line email field (specs/components/text-field.md), after the site's newsletter form: the label
 * above the box in the site's amber, the box at least `size.control.height` tall with `color.border.control`, and a
 * note below it that an [error] replaces. TalkBack names the field by its label (Material's label slot); the
 * placeholder is a hint only. The typed address always reads left to right. It takes a [TextFieldState]: Material 3
 * puts the label above the box (`TextFieldLabelPosition.Above`) only on that overload.
 */
@Composable
fun DsTextField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    supportingText: String? = null,
    error: String? = null,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource? = null,
) {
    val interactions = interactionSource ?: remember { MutableInteractionSource() }
    val focused by interactions.collectIsFocusedAsState()
    val border by animateColorAsState(
        targetValue = if (focused) DsColor.focusRing else DsColor.borderControl,
        animationSpec = tween(DsMotion.durationColor, easing = DsMotion.easingStandard),
        label = "border",
    )
    val note = error ?: supportingText
    OutlinedTextField(
        state = state,
        modifier = modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = DsSize.controlHeight)
            .dsFocusRing(focused, DsColor.focusRing, DsFocus.ringWidth, DsFocus.ringOffset)
            .semantics {
                contentType = ContentType.EmailAddress
                // the error's own words, not Material's generic "Invalid input"
                if (error != null) error(error)
            },
        enabled = enabled,
        // an address reads left to right in every locale
        textStyle = DsTypography.body.copy(textDirection = TextDirection.Ltr),
        label = {
            Text(
                text = label.toUpperCase(Locale.current),
                // the upper case is visual only: TalkBack reads the label as the catalog writes it
                modifier = Modifier.clearAndSetSemantics { text = AnnotatedString(label) },
                style = DsTypography.label,
                letterSpacing = DsLetterSpacing.nav,
            )
        },
        labelPosition = TextFieldLabelPosition.Above(),
        placeholder = placeholder?.let { { Text(text = it, style = DsTypography.body) } },
        supportingText = note?.let { { Text(text = it, style = DsTypography.body) } },
        isError = error != null,
        keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.None,
            autoCorrectEnabled = false,
            keyboardType = KeyboardType.Email,
        ),
        lineLimits = TextFieldLineLimits.SingleLine,
        shape = RoundedCornerShape(DsRadius.control),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = DsColor.textDefault,
            unfocusedTextColor = DsColor.textDefault,
            disabledTextColor = DsColor.textMuted,
            errorTextColor = DsColor.textDefault,
            focusedContainerColor = DsColor.surfacePage,
            unfocusedContainerColor = DsColor.surfacePage,
            disabledContainerColor = DsColor.surfacePage,
            errorContainerColor = DsColor.surfacePage,
            cursorColor = DsColor.textDefault,
            errorCursorColor = DsColor.statusError,
            focusedBorderColor = border,
            unfocusedBorderColor = border,
            disabledBorderColor = DsColor.borderControl,
            errorBorderColor = DsColor.statusError,
            focusedLabelColor = DsColor.textLink,
            unfocusedLabelColor = DsColor.textLink,
            disabledLabelColor = DsColor.textMuted,
            errorLabelColor = DsColor.textLink,
            focusedPlaceholderColor = DsColor.textMuted,
            unfocusedPlaceholderColor = DsColor.textMuted,
            disabledPlaceholderColor = DsColor.textMuted,
            errorPlaceholderColor = DsColor.textMuted,
            focusedSupportingTextColor = DsColor.textMuted,
            unfocusedSupportingTextColor = DsColor.textMuted,
            disabledSupportingTextColor = DsColor.textMuted,
            errorSupportingTextColor = DsColor.statusError,
        ),
        interactionSource = interactions,
    )
}
