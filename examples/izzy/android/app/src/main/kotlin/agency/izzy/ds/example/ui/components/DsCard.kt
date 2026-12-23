package agency.izzy.ds.example.ui.components

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.openPage
import agency.izzy.ds.example.ui.theme.dsFocusRing
import agency.izzy.ds.example.ui.theme.dsUnderline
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
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.Hyphens

/**
 * One service of the services list (specs/components/card.md): its number, title, subtitle and the site's "VIEW
 * DETAILS" link to its [page] on izzy.agency. For TalkBack it is three stops: the title (a heading), the subtitle, and
 * the link, named by the link text then the title (`card_link_name`), so twelve links are told apart; the number is
 * shown but not read. A tap anywhere on the card opens the page, except on the subtitle, which stays selectable text.
 * That tap is a pointer gesture only: it adds no accessibility node, so the link stays the card's one action.
 *
 * The link is a clickable box at least `size.target.android` in each direction, not Compose's text link
 * (`LinkAnnotation`): that puts its action on a child node as small as the text (17 dp), apart from the name.
 * Compose has no link role, so TalkBack reads the name and "double tap to activate" without saying "link".
 */
@Composable
fun DsCard(
    num: String,
    title: String,
    subtitle: String,
    page: String,
    modifier: Modifier = Modifier,
    interactionSource: MutableInteractionSource? = null,
) {
    val interactions = interactionSource ?: remember { MutableInteractionSource() }
    val hovered by interactions.collectIsHoveredAsState()
    val linkInteractions = remember { MutableInteractionSource() }
    val linkHovered by linkInteractions.collectIsHoveredAsState()
    val focused by linkInteractions.collectIsFocusedAsState()
    val uriHandler = LocalUriHandler.current
    val inputMode = LocalInputModeManager.current
    val titleColor by animateColorAsState(
        targetValue = if (hovered) DsColor.textLink else DsColor.textDefault,
        animationSpec = tween(DsMotion.durationColor, easing = DsMotion.easingStandard),
        label = "title",
    )
    val linkColor by animateColorAsState(
        targetValue = if (hovered || linkHovered || focused) DsColor.textLink else DsColor.textMuted,
        animationSpec = tween(DsMotion.durationColor, easing = DsMotion.easingStandard),
        label = "link",
    )
    val linkText = stringResource(R.string.card_view_details)
    val linkName = stringResource(R.string.card_link_name, linkText, title)
    Card(
        modifier = modifier
            .hoverable(interactions)
            .pointerInput(page) { detectTapGestures(onTap = { uriHandler.openPage(page) }) },
        shape = RoundedCornerShape(DsRadius.surface),
        colors = CardDefaults.cardColors(containerColor = DsColor.surfacePage, contentColor = DsColor.textBody),
        border = BorderStroke(DsBorder.widthDefault, DsColor.borderDivider),
    ) {
        Column(Modifier.padding(DsSpace.stackXl), verticalArrangement = Arrangement.spacedBy(DsSpace.stackXs)) {
            Text(
                text = num,
                modifier = Modifier.clearAndSetSemantics { },
                color = DsColor.textLink,
                style = DsTypography.label,
                letterSpacing = DsLetterSpacing.nav,
            )
            Text(
                text = title,
                modifier = Modifier.semantics { heading() },
                color = titleColor,
                // only a word wider than its line is hyphenated: the line breaking stays the default, simple one
                style = DsTypography.title.copy(hyphens = Hyphens.Auto),
            )
            // Its own taps end here, so a tap on the subtitle opens nothing; a long press still selects it.
            Box(Modifier.pointerInput(Unit) { detectTapGestures { } }) {
                // Selecting needs the focus, and a pointer or a finger gives it. For the keyboard it would be a stop on every
                // card that shows nothing and does nothing.
                SelectionContainer(Modifier.focusProperties { canFocus = inputMode.inputMode != InputMode.Keyboard }) {
                    Text(text = subtitle, color = DsColor.textBody, style = DsTypography.body.copy(hyphens = Hyphens.Auto))
                }
            }
            Box(
                modifier = Modifier
                    .dsFocusRing(focused, DsColor.focusRing, DsFocus.ringWidth, DsFocus.ringOffset)
                    .clickable(interactionSource = linkInteractions, indication = null) { uriHandler.openPage(page) }
                    .semantics { contentDescription = linkName }
                    .sizeIn(minWidth = DsSize.targetAndroid, minHeight = DsSize.targetAndroid),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(
                    text = linkText,
                    color = linkColor,
                    style = DsTypography.label,
                    modifier = Modifier.dsUnderline(linkColor),
                    letterSpacing = DsLetterSpacing.label,
                )
            }
        }
    }
}
