package agency.izzy.ds.example.ui.components

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.theme.dsFocusRing
import agency.izzy.ds.tokens.DsBorder
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsFocus
import agency.izzy.ds.tokens.DsLetterSpacing
import agency.izzy.ds.tokens.DsMotion
import agency.izzy.ds.tokens.DsRadius
import agency.izzy.ds.tokens.DsSize
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.intl.Locale
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.toUpperCase

/** The site's two buttons: `.btn-primary`, a filled block, and `.btn-secondary`, an underlined text action. */
enum class DsButtonVariant { Primary, Secondary }

/**
 * The action of a place (specs/components/button.md): "BOOK A SCOPING CALL", "GO HOME". [text] is the catalog's label;
 * it shows in upper case and TalkBack reads it as the catalog has it. A [loading] button is disabled and reads the
 * site's "SENDING…" (`contactPage.formSending`). Navigation is the caller's [onClick]: there is no link form.
 */
@Composable
fun DsButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: DsButtonVariant = DsButtonVariant.Primary,
    enabled: Boolean = true,
    loading: Boolean = false,
    interactionSource: MutableInteractionSource? = null,
) {
    val interactions = interactionSource ?: remember { MutableInteractionSource() }
    val hovered by interactions.collectIsHoveredAsState()
    val focused by interactions.collectIsFocusedAsState()
    val pressed by interactions.collectIsPressedAsState()
    val active = enabled && !loading
    val label = if (loading) stringResource(R.string.button_sending) else text
    // The spec's opacities and press scale are the site's own numbers (components.css:8-82); the tokens have none.
    val alpha by animateFloatAsState(
        targetValue = if (!active) 0.5f else if (hovered && variant == DsButtonVariant.Primary) 0.88f else 1f,
        animationSpec = tween(DsMotion.durationColor, easing = DsMotion.easingStandard),
        label = "alpha",
    )
    val scale = if (pressed && active && variant == DsButtonVariant.Primary) 0.97f else 1f
    val ring = Modifier.dsFocusRing(focused, DsColor.focusRing, DsFocus.ringWidth, DsFocus.ringOffset)
    // The spec's hover, focus and press looks are drawn here; Material's state-layer ripple would add a second look.
    CompositionLocalProvider(LocalRippleConfiguration provides null) {
        when (variant) {
            DsButtonVariant.Primary -> Button(
                onClick = onClick,
                modifier = modifier
                    .graphicsLayer { scaleX = scale; scaleY = scale }
                    .alpha(alpha)
                    .then(ring)
                    .defaultMinSize(minHeight = DsSize.controlHeight),
                enabled = active,
                shape = RoundedCornerShape(DsRadius.control),
                colors = ButtonDefaults.buttonColors(
                    containerColor = DsColor.actionPrimary,
                    contentColor = DsColor.textOnAction,
                    disabledContainerColor = DsColor.actionPrimary,
                    disabledContentColor = DsColor.textOnAction,
                ),
                contentPadding = PaddingValues(horizontal = DsSpace.inlineMd, vertical = DsSpace.inlineXs),
                interactionSource = interactions,
            ) { ButtonLabel(label) }
            DsButtonVariant.Secondary -> {
                val color by animateColorAsState(
                    targetValue = if (hovered && active) DsColor.textLink else DsColor.textMuted,
                    animationSpec = tween(DsMotion.durationColor, easing = DsMotion.easingStandard),
                    label = "color",
                )
                TextButton(
                    onClick = onClick,
                    modifier = modifier
                        .alpha(alpha)
                        .then(ring)
                        .sizeIn(minWidth = DsSize.targetAndroid, minHeight = DsSize.targetAndroid),
                    enabled = active,
                    shape = RoundedCornerShape(DsRadius.control),
                    colors = ButtonDefaults.textButtonColors(contentColor = color, disabledContentColor = color),
                    contentPadding = PaddingValues(),
                    interactionSource = interactions,
                ) {
                    // `.btn-secondary`: `padding: 0 0 4px` and a 1 px bottom line in the text's colour.
                    val line = DsBorder.widthDefault
                    ButtonLabel(
                        label,
                        Modifier
                            .drawBehind {
                                val y = size.height - line.toPx() / 2
                                drawLine(color, Offset(0f, y), Offset(size.width, y), strokeWidth = line.toPx())
                            }
                            .padding(bottom = DsSpace.inlineXs),
                    )
                }
            }
        }
    }
}

@Composable
private fun ButtonLabel(label: String, modifier: Modifier = Modifier) {
    Text(
        text = label.toUpperCase(Locale.current),
        // the upper case is visual only: TalkBack reads the label as the catalog writes it
        modifier = modifier.clearAndSetSemantics { text = AnnotatedString(label) },
        style = DsTypography.label,
        letterSpacing = DsLetterSpacing.label,
        textAlign = TextAlign.Center,
    )
}
