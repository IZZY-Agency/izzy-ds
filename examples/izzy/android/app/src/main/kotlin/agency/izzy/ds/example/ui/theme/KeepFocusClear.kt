package agency.izzy.ds.example.ui.theme

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp

/**
 * A vertical scroller in [content] that runs under [bars] stops with what has the focus clear of them and with [room]
 * for the ring round it. Compose alone scrolls only until the element touches the scroller's edge: the ring, which is
 * drawn outside the element ([dsFocusRing]), is cut there, and the content padding is not taken off, so the element
 * itself can end under a bar.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun KeepFocusClear(bars: PaddingValues, room: Dp, content: @Composable () -> Unit) {
    val platform = LocalBringIntoViewSpec.current
    val density = LocalDensity.current
    val spec = remember(platform, density, bars, room) { ClearSpec(platform, density, bars, room) }
    CompositionLocalProvider(LocalBringIntoViewSpec provides spec, content = content)
}

/** The platform's own rule, in the part of the scroller that no bar covers. */
@OptIn(ExperimentalFoundationApi::class)
private class ClearSpec(private val platform: BringIntoViewSpec, density: Density, bars: PaddingValues, room: Dp) : BringIntoViewSpec {
    private val gap = with(density) { room.toPx() }
    private val top = with(density) { bars.calculateTopPadding().toPx() }
    private val bottom = with(density) { bars.calculateBottomPadding().toPx() }

    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float =
        platform.calculateScrollDistance(offset - top - gap, size, containerSize - top - bottom - 2 * gap)
}
