package agency.izzy.ds.kit

import androidx.compose.foundation.interaction.FocusInteraction
import androidx.compose.foundation.interaction.HoverInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.geometry.Offset

/** The interaction states a preview can hold a component in. */
enum class DsInteractionState { Pressed, Focused, Hovered }

/**
 * An interaction source that holds [state], for a preview of a pressed, focused or hovered component. The interaction
 * is emitted after the first frame, once the component's indication collects the source.
 */
@Composable
fun rememberDsInteraction(state: DsInteractionState): MutableInteractionSource {
    val source = remember { MutableInteractionSource() }
    LaunchedEffect(source, state) {
        withFrameNanos { }
        source.emit(
            when (state) {
                DsInteractionState.Pressed -> PressInteraction.Press(Offset.Zero)
                DsInteractionState.Focused -> FocusInteraction.Focus()
                DsInteractionState.Hovered -> HoverInteraction.Enter()
            },
        )
    }
    return source
}
