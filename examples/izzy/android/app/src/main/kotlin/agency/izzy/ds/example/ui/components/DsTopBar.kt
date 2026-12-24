package agency.izzy.ds.example.ui.components

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.theme.dsFocusRing
import agency.izzy.ds.tokens.DsBorder
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsFocus
import agency.izzy.ds.tokens.DsLetterSpacing
import agency.izzy.ds.tokens.DsRadius
import agency.izzy.ds.tokens.DsSize
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.zIndex

/**
 * The app's header (specs/components/navigation.md): a Material top app bar with the screen's [title], a heading, and
 * the site's language switch, EN and FR, as one single-choice segmented row, which moves below the title when the two
 * don't fit on one line. Each language is named by its visible
 * code (WCAG 2.5.3) and described by the site's own text ("Switch to English"), which TalkBack reads as the action
 * ("double tap to Switch to English"). [onLanguageChange] gets "en" or "fr"; the app sets its own locale with it.
 * [focusedLanguage] forces the focused look on one segment (the gallery's `focus` state).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DsTopBar(
    title: String,
    language: String,
    onLanguageChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    focusedLanguage: MutableInteractionSource? = null,
) {
    val languages = listOf(
        Language("en", stringResource(R.string.lang_option_en), stringResource(R.string.nav_switch_to_english)),
        Language("fr", stringResource(R.string.lang_option_fr), stringResource(R.string.nav_switch_to_french)),
    )
    Column(modifier) {
        TopAppBar(
            title = {
                // One flow, not the bar's title and actions: the actions take their width first, and at the large text sizes
                // that left the title too little for one word. The switch goes to a row of its own when both don't fit
                // with room between them.
                FlowRow(
                    // the bar sets its title 16 dp in: 4 dp more put it on the page's gutter, 20 dp
                    modifier = Modifier.fillMaxWidth()
                        .padding(start = DsSpace.inlineXs, top = DsSpace.stackXs, end = DsSpace.pageGutter, bottom = DsSpace.stackXs),
                    horizontalArrangement = SpaceBetweenAtLeast(DsSpace.inlineMd),
                    verticalArrangement = Arrangement.spacedBy(DsSpace.stackXs),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = title,
                        modifier = Modifier.semantics { heading() },
                        style = DsTypography.title,
                    )
                    // the ring is the focus look, as on DsButton; Material's state layer would add a second one
                    CompositionLocalProvider(LocalRippleConfiguration provides null) {
                        SingleChoiceSegmentedButtonRow {
                            languages.forEachIndexed { index, option ->
                                val own = remember { MutableInteractionSource() }
                                val interactions = if (index == 0 && focusedLanguage != null) focusedLanguage else own
                                val focused by interactions.collectIsFocusedAsState()
                                val selected = option.code == language
                                SegmentedButton(
                                    selected = selected,
                                    onClick = { onLanguageChange(option.code) },
                                    shape = SegmentedButtonDefaults.itemShape(index, languages.size, RoundedCornerShape(DsRadius.control)),
                                    modifier = Modifier
                                        // Material stacks the selected segment 5 above the rest: it would cover the ring's side
                                        .zIndex(if (focused) FOCUSED_ABOVE_SELECTED else 0f)
                                        .sizeIn(minWidth = DsSize.targetAndroid, minHeight = DsSize.targetAndroid)
                                        .dsFocusRing(focused, DsColor.focusRing, DsFocus.ringWidth, DsFocus.ringOffset)
                                        .semantics { onClick(label = option.description, action = null) },
                                    colors = SegmentedButtonDefaults.colors(
                                        activeContainerColor = DsColor.surfacePage,
                                        activeContentColor = DsColor.textLink,
                                        activeBorderColor = DsColor.borderControl,
                                        inactiveContainerColor = DsColor.surfacePage,
                                        inactiveContentColor = DsColor.textMuted,
                                        inactiveBorderColor = DsColor.borderControl,
                                    ),
                                    border = BorderStroke(DsBorder.widthDefault, DsColor.borderControl),
                                    interactionSource = interactions,
                                    icon = {},
                                ) {
                                    Text(
                                        text = option.label,
                                        style = DsTypography.label,
                                        letterSpacing = DsLetterSpacing.nav,
                                        textDecoration = if (selected) TextDecoration.Underline else TextDecoration.None,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(
                containerColor = DsColor.surfacePage,
                titleContentColor = DsColor.textDefault,
            ),
        )
        HorizontalDivider(thickness = DsBorder.widthDefault, color = DsColor.borderDivider)
    }
}

private const val FOCUSED_ABOVE_SELECTED = 6f

/** [Arrangement.SpaceBetween] with a least room of [spacing], which a flow counts when it decides what fits on a row. */
private class SpaceBetweenAtLeast(override val spacing: Dp) : Arrangement.Horizontal by Arrangement.SpaceBetween

private class Language(val code: String, val label: String, val description: String)
