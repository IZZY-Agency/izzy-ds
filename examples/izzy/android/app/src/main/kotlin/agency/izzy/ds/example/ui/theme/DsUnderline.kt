package agency.izzy.ds.example.ui.theme

import agency.izzy.ds.tokens.DsBorder
import agency.izzy.ds.tokens.DsSpace
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color

/**
 * The site's `.btn-secondary` underline (components.css): `padding: 0 0 4px` and a 1 px bottom line in the text's
 * [color], 4 px under the text rather than on its baseline. The secondary DsButton and the card's "VIEW DETAILS" link
 * are that one site element, so both draw it through this modifier.
 */
fun Modifier.dsUnderline(color: Color): Modifier = this
    .drawBehind {
        val line = DsBorder.widthDefault.toPx()
        val y = size.height - line / 2
        drawLine(color, Offset(0f, y), Offset(size.width, y), strokeWidth = line)
    }
    .padding(bottom = DsSpace.inlineXs)
