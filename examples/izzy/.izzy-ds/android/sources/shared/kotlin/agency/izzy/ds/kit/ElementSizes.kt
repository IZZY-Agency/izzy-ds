package agency.izzy.ds.kit

import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/** An element's uncut size on the screen in whole dp, rounded as ATF rounds, and whether less of it than that is there. */
data class FullSize(val width: Int, val height: Int, val cut: Boolean)

/** A rectangle in whole pixels of the screen, as an accessibility node gives its bounds. */
data class ScreenBounds(val left: Int, val top: Int, val right: Int, val bottom: Int)

/** What the match reads of one Compose node: the [bounds] accessibility gives it, its [text] and its [size], `null` when unknown. */
class ComposeNode(val bounds: ScreenBounds, val text: String, val clickable: Boolean, val size: FullSize?)

/**
 * The full size of the one node of [nodes] that has ATF's [bounds] and [text], and a click action exactly when ATF says
 * [clickable]. `null` when none has, or when several do: then nothing says which one ATF means. None has when a target's touch area overlaps its neighbour's, as Compose gives
 * accessibility only the part that is left of it. That the one match is the very node ATF read is not proven: neither
 * ATF nor Compose gives an identifier that links the two on both engines.
 */
fun fullSizeOf(bounds: ScreenBounds, text: String, clickable: Boolean, nodes: List<ComposeNode>): FullSize? =
    nodes.filter { it.bounds == bounds && it.text == text && it.clickable == clickable }.singleOrNull()?.size

/**
 * The nodes of every composition below [rootView], read once, on the main thread, when the first size is asked for. ATF
 * has only the part of an element that is on the screen; Compose's own node has the rest.
 */
class ComposeNodes(rootView: View) {
    private val nodes by lazy(LazyThreadSafetyMode.NONE) {
        viewsOf(rootView).filterIsInstance<ViewRootForTest>().flatMap { compositionNodes(it) }.toList()
    }

    /** The full size of ATF's element [e], or `null` when not exactly one node matches it ([fullSizeOf]). */
    fun fullSize(e: ViewHierarchyElement): FullSize? {
        val b = e.boundsInScreen
        return fullSizeOf(ScreenBounds(b.left, b.top, b.right, b.bottom), e.text?.toString().orEmpty(), e.isClickable, nodes)
    }

    private fun viewsOf(v: View): Sequence<View> = sequence {
        yield(v)
        if (v is ViewGroup) for (i in 0 until v.childCount) yieldAll(viewsOf(v.getChildAt(i)))
    }

    private fun nodesOf(n: SemanticsNode): Sequence<SemanticsNode> = sequence {
        yield(n)
        for (child in n.children) yieldAll(nodesOf(child))
    }

    private fun compositionNodes(composition: ViewRootForTest): Sequence<ComposeNode> {
        val at = IntArray(2).also { composition.view.getLocationOnScreen(it) }
        val root = composition.semanticsOwner.unmergedRootSemanticsNode
        val whole = root.boundsInRoot
        return nodesOf(root).map { n ->
            val clickable = n.config.getOrNull(SemanticsActions.OnClick) != null
            ComposeNode(onScreen(n.touchBoundsInRoot.intersect(whole), at[0], at[1]), textOf(n), clickable, sizeOf(n, clickable))
        }
    }

    private fun onScreen(r: Rect, x: Int, y: Int) =
        ScreenBounds(floor(r.left).toInt() + x, floor(r.top).toInt() + y, ceil(r.right).toInt() + x, ceil(r.bottom).toInt() + y)

    private fun textOf(n: SemanticsNode): String =
        (n.config.getOrNull(SemanticsProperties.EditableText) ?: n.config.getOrNull(SemanticsProperties.Text)?.firstOrNull())?.text.orEmpty()

    /**
     * A clickable's touch area, which is what Compose reports of it uncut: its size, or the node's minimum touch target
     * where that is larger. Cut is what the layout is: a touch area that only the window's edge trims is not. Both are held
     * against the clipped bounds as the node is drawn, so its [drawnScale] is in them; `null` when it has none.
     */
    private fun sizeOf(n: SemanticsNode, clickable: Boolean): FullSize? {
        val scale = drawnScale(n) ?: return null
        val density = n.layoutInfo.density.density
        val least = n.layoutInfo.viewConfiguration.minimumTouchTargetSize
        val width = n.size.width / density
        val height = n.size.height / density
        val seen = n.boundsInRoot
        return FullSize(
            width = ((if (clickable) max(width, least.width.value) else width) * scale.x).roundToInt(),
            height = ((if (clickable) max(height, least.height.value) else height) * scale.y).roundToInt(),
            cut = seen.width < n.size.width * scale.x - 0.5f || seen.height < n.size.height * scale.y - 0.5f,
        )
    }

    /**
     * The scale [n] is drawn at in its composition, its ancestors' and its own modifiers' together: (1, 1) without a
     * transform. `null` when that does not tell its size: it is turned or mirrored, or it can't be told which of its
     * modifiers its bounds are of. Compose names that modifier nowhere; it has the node's size and place, and where several
     * have, they must be drawn at one scale.
     */
    private fun drawnScale(n: SemanticsNode): Offset? {
        val at = n.positionInRoot
        val own = (n.layoutInfo.getModifierInfo().map { it.coordinates } + n.layoutInfo.coordinates)
            .filter { it.isAttached && it.size == n.size && it.localToRoot(Offset.Zero) == at }
        val scales = own.map { drawnScale(it) }
        val first = scales.firstOrNull() ?: return null
        return first.takeIf { scales.all { s -> s != null && abs(s.x - first.x) < SAME_SCALE && abs(s.y - first.y) < SAME_SCALE } }
    }

    /** Where a square's sides go says how [c] is drawn; `null` unless it stays upright. */
    private fun drawnScale(c: LayoutCoordinates): Offset? {
        val o = c.localToRoot(Offset.Zero)
        val right = c.localToRoot(Offset(SQUARE, 0f)) - o
        val down = c.localToRoot(Offset(0f, SQUARE)) - o
        val upright = abs(right.y) < SQUARE * SAME_SCALE && abs(down.x) < SQUARE * SAME_SCALE
        return Offset(right.x / SQUARE, down.y / SQUARE).takeIf { upright && it.x > 0f && it.y > 0f }
    }

    private companion object {
        const val SQUARE = 1000f // px, about a screen: large enough for a small turn to show
        const val SAME_SCALE = 1e-4f // a tenth of a pixel over it; a float at 2000 px is exact to 0.0002
    }
}
