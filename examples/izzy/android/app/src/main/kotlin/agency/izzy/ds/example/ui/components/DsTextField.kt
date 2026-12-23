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
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldLabelPosition
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.graphics.SolidColor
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
 * placeholder is a hint only. The typed address always reads left to right. It is Material's outlined field built from
 * its parts (a [BasicTextField] with the outlined decorator), as `OutlinedTextField` has no way to draw the focus ring
 * around the box alone. It takes a [TextFieldState]: Material 3 puts the label above the box
 * (`TextFieldLabelPosition.Above`) only there.
 */
@OptIn(ExperimentalMaterial3Api::class)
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
    val colors = OutlinedTextFieldDefaults.colors(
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
    )
    val shape = RoundedCornerShape(DsRadius.control)
    val textColor = if (enabled) DsColor.textDefault else DsColor.textMuted
    // an address reads left to right in every locale, and so does the hint that shows one
    val address = DsTypography.body.copy(textDirection = TextDirection.Ltr)
    val lineLimits = TextFieldLineLimits.SingleLine
    CompositionLocalProvider(LocalTextSelectionColors provides colors.textSelectionColors) {
        BasicTextField(
            state = state,
            modifier = modifier
                .fillMaxWidth()
                .semantics {
                    contentType = ContentType.EmailAddress
                    // the error's own words, not Material's generic "Invalid input"
                    if (error != null) error(error)
                }
                .defaultMinSize(minHeight = DsSize.controlHeight),
            enabled = enabled,
            textStyle = address.copy(color = textColor),
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Email,
            ),
            lineLimits = lineLimits,
            interactionSource = interactions,
            cursorBrush = SolidColor(if (error != null) DsColor.statusError else DsColor.textDefault),
            decorator = OutlinedTextFieldDefaults.decorator(
                state = state,
                enabled = enabled,
                lineLimits = lineLimits,
                outputTransformation = null,
                interactionSource = interactions,
                labelPosition = TextFieldLabelPosition.Above(),
                label = {
                    Text(
                        text = label.toUpperCase(Locale.current),
                        // the upper case is visual only: TalkBack reads the label as the catalog writes it
                        modifier = Modifier.clearAndSetSemantics { text = AnnotatedString(label) },
                        style = DsTypography.label,
                        letterSpacing = DsLetterSpacing.nav,
                    )
                },
                placeholder = placeholder?.let { { Text(text = it, modifier = Modifier.fillMaxWidth(), style = address) } },
                supportingText = note?.let {
                    {
                        // an error is said by the field (its `error` above), so the drawn words are not a second stop
                        val drawnOnly = if (error != null) Modifier.clearAndSetSemantics { } else Modifier
                        Text(text = it, modifier = drawnOnly, style = DsTypography.body)
                    }
                },
                isError = error != null,
                colors = colors,
                container = {
                    OutlinedTextFieldDefaults.Container(
                        enabled = enabled,
                        isError = error != null,
                        interactionSource = interactions,
                        modifier = Modifier.dsFocusRing(focused, DsColor.focusRing, DsFocus.ringWidth, DsFocus.ringOffset),
                        colors = colors,
                        shape = shape,
                    )
                },
            ),
        )
    }
}
