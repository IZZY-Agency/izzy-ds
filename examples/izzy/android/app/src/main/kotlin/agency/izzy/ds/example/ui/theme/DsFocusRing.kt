package agency.izzy.ds.example.ui.theme

import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp

/**
 * The site's focus ring (`:focus-visible`, base.css:45-48 at b078e5c): a [width] line of [color] drawn [offset] outside
 * the element, square, while [visible]. Each component passes the ring's tokens itself (`DsColor.focusRing`,
 * `DsFocus.ringWidth`, `DsFocus.ringOffset`), so its own token usage names them.
 */
fun Modifier.dsFocusRing(visible: Boolean, color: Color, width: Dp, offset: Dp): Modifier =
    drawWithContent {
        drawContent()
        if (visible) {
            val stroke = width.toPx()
            val outset = offset.toPx() + stroke / 2
            drawRect(
                color = color,
                topLeft = Offset(-outset, -outset),
                size = Size(size.width + 2 * outset, size.height + 2 * outset),
                style = Stroke(stroke),
            )
        }
    }
