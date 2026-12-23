package agency.izzy.ds.example.ui.components

import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsLetterSpacing
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.intl.Locale
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.toUpperCase

/**
 * What a screen says when there is nothing to show, and where to go next (specs/patterns/empty-state.md), from the
 * site's 404 page: the label (a heading), the description, and one primary [DsButton] when [action] is given. The
 * column is centred; a caller that can be short of space puts it in a scrolling container.
 */
@Composable
fun DsEmptyState(
    title: String,
    message: String,
    action: String?,
    onAction: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(horizontal = DsSpace.pageGutter, vertical = DsSpace.stackXl),
        verticalArrangement = Arrangement.spacedBy(DsSpace.stackMd),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = title.toUpperCase(Locale.current),
            // the upper case is visual only: TalkBack reads the title as the catalog writes it
            modifier = Modifier.clearAndSetSemantics {
                text = AnnotatedString(title)
                heading()
            },
            color = DsColor.textMuted,
            style = DsTypography.eyebrow,
            letterSpacing = DsLetterSpacing.eyebrow,
            textAlign = TextAlign.Center,
        )
        Text(text = message, color = DsColor.textBody, style = DsTypography.body, textAlign = TextAlign.Center)
        if (action != null) DsButton(text = action, onClick = onAction)
    }
}
