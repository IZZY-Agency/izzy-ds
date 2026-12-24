package agency.izzy.ds.kit

import android.graphics.Matrix
import android.graphics.PointF
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.resolveDefaults
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.isSpecified
import java.util.BitSet
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** A text as its element lays it out, wherever the element stands: nothing here is cut by a clip or a scrolled edge. */
internal interface LaidText {
    val text: String
    val lines: Int
    fun start(line: Int): Int
    fun end(line: Int): Int

    /** How far [line] reaches up and down from its baseline, in the text's own pixels. */
    fun rise(line: Int): Float
    fun fall(line: Int): Float

    /** Where the left edge of the character [at] stands on the baseline of [line], in the window's pixels. */
    fun place(line: Int, at: Int): PointF

    /** The weight of the character [at], and its size in sp when it was declared in sp; `null` where it can't be read. */
    fun weight(at: Int): Int?
    fun sp(at: Int, drawnAt: Float): Float?
}

private class ComposeLaidText(private val layout: TextLayoutResult, private val node: SemanticsNode, private val dx: Int, private val dy: Int) : LaidText {
    override val text = layout.layoutInput.text.text
    override val lines = layout.lineCount
    override fun start(line: Int) = layout.getLineStart(line)
    override fun end(line: Int) = layout.getLineEnd(line)
    override fun rise(line: Int) = layout.getLineBaseline(line) - layout.getLineTop(line)
    override fun fall(line: Int) = layout.getLineBottom(line) - layout.getLineBaseline(line)
    override fun place(line: Int, at: Int): PointF =
        node.layoutInfo.coordinates.localToRoot(Offset(layout.getBoundingBox(at).left, layout.getLineBaseline(line))).let { PointF(it.x + dx, it.y + dy) }
    private fun <T> style(at: Int, of: (androidx.compose.ui.text.SpanStyle) -> T?): T? = layout.layoutInput.text.spanStyles.lastOrNull { at in it.start until it.end && of(it.item) != null }?.let { of(it.item) }
    override fun weight(at: Int) = (style(at) { it.fontWeight } ?: layout.layoutInput.style.fontWeight ?: FontWeight.Normal).weight
    override fun sp(at: Int, drawnAt: Float): Float? {
        val size = style(at) { s -> s.fontSize.takeIf { it.isSp || it.isEm } } ?: layout.layoutInput.style.fontSize
        // a text that was sized to fit, for one, is drawn at another size than its style says
        return if (size.isSp && abs(with(layout.layoutInput.density) { size.toPx() } - drawnAt) <= drawnAt / 100) size.value else null
    }
}

/**
 * The layout as it is drawn. What Compose 1.11's BasicText gives the semantics differs from it in two ways, and is laid out
 * again then. For a style without a font size it is made without the default one (12 pixels instead of 14 sp). And its lines
 * run over all the width the text could have had, where the drawn ones are as wide as the text: a line that does not begin
 * at the left (another direction or alignment) lies elsewhere.
 */
private fun TextLayoutResult.asDrawn(): TextLayoutResult {
    fun again(constraints: Constraints) = layoutInput.let { i ->
        TextMeasurer(i.fontFamilyResolver, i.density, i.layoutDirection, 0)
            .measure(i.text, resolveDefaults(i.style, i.layoutDirection), i.overflow, i.softWrap, i.maxLines, i.placeholders, constraints, skipCache = true)
    }
    val sized = if (layoutInput.style.fontSize.isSpecified) this else again(layoutInput.constraints)
    val beside = (0 until sized.lineCount).any { sized.getLineRight(it) > sized.size.width + 1 }
    return if (beside) again(layoutInput.constraints.copy(minWidth = sized.size.width, maxWidth = sized.size.width)) else sized
}

private class ViewLaidText(private val view: TextView, private val layout: android.text.Layout, private val toWindow: Matrix) : LaidText {
    override val text = layout.text.toString()
    override val lines = layout.lineCount
    override fun start(line: Int) = layout.getLineStart(line)
    override fun end(line: Int) = layout.getLineEnd(line)
    override fun rise(line: Int) = (layout.getLineBaseline(line) - layout.getLineTop(line)).toFloat()
    override fun fall(line: Int) = (layout.getLineBottom(line) - layout.getLineBaseline(line)).toFloat()
    override fun place(line: Int, at: Int): PointF {
        val right = if (at + 1 < layout.getLineEnd(line)) layout.getPrimaryHorizontal(at + 1) else layout.getPrimaryHorizontal(at)
        val p = floatArrayOf(min(layout.getPrimaryHorizontal(at), right) + view.totalPaddingLeft - view.scrollX, layout.getLineBaseline(line).toFloat() + view.totalPaddingTop - view.scrollY)
        toWindow.mapPoints(p)
        return PointF(p[0], p[1])
    }
    override fun weight(at: Int): Int? = null
    override fun sp(at: Int, drawnAt: Float): Float? = null
}

/**
 * An element of the semantics tree ([node]) or a [view], in the window's pixels: [box] is the whole of it, [seen] what its
 * clips leave. [clears]: it says nothing of what is within it, but may say a text of its own instead ([says]), as a label
 * drawn in capitals does.
 */
internal class Element(val name: String, val inactive: Boolean, val box: RectF, val seen: RectF, val laid: LaidText?, val editable: Boolean, val clears: Boolean, val says: String?, val node: SemanticsNode?, val view: View?) {
    /** The text accessibility knows it by, `null` when it has none. */
    val text: String? get() = (laid?.text ?: says)?.takeIf { it.isNotBlank() }
}

/** [words] without spaces, and in one case: what a text and its drawing in capitals, or in more than one line, share. */
internal fun bare(words: String) = words.filterNot { it.isWhitespace() }.lowercase(java.util.Locale.ROOT)

/**
 * What a run of text belongs to. [element]: the one that says it, or the one that hides it ([hidden]); `null` when none
 * is known, and then nothing of the elements around it is taken for its own. [from]: where the run begins in the element's
 * text. [unsure]: two elements could be its own and differ, or a disabled one lies there that does not say these words.
 * [places]: every element, and place in its text, that could be the run's: its size and weight are known where all agree.
 */
internal class Owner(val element: Element?, val from: Int?, val hidden: Boolean = false, val unsure: Boolean = false, val places: List<Pair<Element, Int>> = if (element == null || from == null) emptyList() else listOf(element to from))

/**
 * Whether [runs] are all the text this element shows: every letter of each line that its clips leave, or, where it is not
 * known which letters a run draws, the element's words.
 */
internal fun Element.isAllIn(runs: List<Pair<Run, Int?>>): Boolean {
    if (bare(runs.joinToString("") { it.first.text }) == bare(text.orEmpty())) return true
    if (laid == null || runs.any { it.second == null }) return false
    val drawn = BitSet()
    for ((run, from) in runs) drawn.set(from!!, from + run.text.length)
    return (0 until laid.lines).filter { laid.start(it) < laid.end(it) }.all { line ->
        val y = laid.place(line, laid.start(line)).y
        // a line above or below what is seen is not drawn
        y + laid.fall(line) <= seen.top || y - laid.rise(line) >= seen.bottom ||
            (laid.start(line) until laid.end(line)).all { drawn[it] || laid.text[it].isWhitespace() || isMark(laid.text[it]) || laid.text[it] == '\uFFFD' } // an inline picture's place
    }
}

/** The elements of the window [root], from the back to the front. */
internal fun elementsOf(root: View): List<Element> {
    fun views(v: View): Sequence<View> = sequence {
        yield(v)
        if (v is ViewGroup) for (i in 0 until v.childCount) yieldAll(views(v.getChildAt(i)))
    }
    val out = mutableListOf<Element>()
    for (v in views(root)) {
        val at = IntArray(2).also { v.getLocationInWindow(it) }
        val whole = RectF(at[0].toFloat(), at[1].toFloat(), at[0] + v.width.toFloat(), at[1] + v.height.toFloat())
        if (v !is ViewRootForTest) {
            val laid = (v as? TextView)?.layout?.let { layout ->
                val onScreen = IntArray(2).also { root.getLocationOnScreen(it) }
                ViewLaidText(v, layout, Matrix().also { v.transformMatrixToGlobal(it); it.postTranslate(-onScreen[0].toFloat(), -onScreen[1].toFloat()) })
            }
            val off = generateSequence(v) { it.parent as? View }.any { !it.isEnabled }
            out += Element((v as? TextView)?.let { v.javaClass.simpleName } ?: "text", off, whole, whole, laid, editable = false, clears = false, null, null, v)
            continue
        }
        fun walk(n: SemanticsNode, role: String?, off: Boolean) {
            val b = n.boundsInRoot
            val inactive = off || n.config.getOrNull(SemanticsProperties.Disabled) != null
            val name = n.config.getOrNull(SemanticsProperties.TestTag) ?: n.config.getOrNull(SemanticsProperties.Role)?.toString() ?: role
            val seen = RectF(b.left + at[0], b.top + at[1], b.right + at[0], b.bottom + at[1])
            val left = n.positionInRoot.x + at[0]
            val top = n.positionInRoot.y + at[1]
            val box = RectF(min(seen.left, left), min(seen.top, top), max(seen.right, left + n.size.width), max(seen.bottom, top + n.size.height))
            out += Element(
                name ?: "text", inactive, box, seen, layoutOf(n)?.let { ComposeLaidText(it.asDrawn(), n, at[0], at[1]) },
                n.config.getOrNull(SemanticsProperties.EditableText) != null, n.config.isClearingSemantics,
                if (n.config.isClearingSemantics) n.config.getOrNull(SemanticsProperties.Text)?.joinToString(", ") { it.text } else null, n, null,
            )
            for (c in n.children) walk(c, name, inactive)
        }
        walk(v.semanticsOwner.unmergedRootSemanticsNode, null, false)
    }
    return out
}

/** Whether [words], as drawn, are what [text] says from [from] on. A line that was cut has an ellipsis in the place of a letter. */
private fun says(text: String, from: Int, words: String): Boolean =
    from >= 0 && from + words.length <= text.length && words.indices.all { words[it] == text[from + it] || standsForCut(words[it]) }

/** Where [run] stands in this text: the places in it that hold its words, with how far they lie from where it was drawn. */
private fun LaidText.placesOf(run: Run, startX: Float, startY: Float): List<Pair<Int, Float>> {
    val near = max(2f, run.em / 5)
    val out = mutableListOf<Pair<Int, Float>>()
    for (line in 0 until lines) {
        if (start(line) >= end(line) || abs(place(line, start(line)).y - startY) > max(1.5f, run.em / 10) && run.problem != NotMeasured.ROTATED) continue
        for (from in start(line) until end(line)) {
            if (!says(text, from, run.text)) continue
            val p = place(line, from + run.first)
            val off = max(abs(p.x - startX), abs(p.y - startY))
            if (off <= near) out += from to off
        }
    }
    return out
}

/**
 * The owner of [run], which stands [dx], [dy] from its place in the window: the element whose text has these words on this
 * line at this place. Words alone never make an element the owner, but in a text field, which does not say where in it its
 * text stands. [sameName]: whether two elements go by the same name.
 */
internal fun List<Element>.ownerOf(run: Run, dx: Float, dy: Float, sameName: (Element, Element) -> Boolean): Owner {
    val x = run.start.x - dx
    val y = run.start.y - dy
    val box = RectF(run.box).apply { offset(-dx, -dy) }
    val placed = flatMap { e -> e.laid?.placesOf(run, x, y).orEmpty().map { (from, off) -> Triple(e, from, off) } }
    if (placed.isNotEmpty()) {
        val nearest = placed.minOf { it.third }
        val own = placed.filter { it.third <= nearest + 0.5f }
        val first = own.first()
        val alike = own.all { it.first === first.first || (it.first.inactive == first.first.inactive && sameName(it.first, first.first)) }
        return Owner(first.first, own.map { it.second }.distinct().singleOrNull(), unsure = !alike, places = own.map { it.first to it.second })
    }
    val fields = filter { e -> e.editable && e.box.contains(x, y) && e.laid?.text?.contains(run.text.trim()) == true }
    if (fields.isNotEmpty()) {
        val text = fields.first().laid!!.text
        val from = text.indexOf(run.text)
        return Owner(fields.first(), from.takeIf { it >= 0 && text.indexOf(run.text, it + 1) < 0 }, unsure = fields.size > 1)
    }
    val saying = filter { e -> e.says != null && e.box.contains(x, y) && bare(e.says).contains(bare(run.text)) }
    if (saying.isNotEmpty()) return saying.minBy { it.box.width() * it.box.height() }.let { e -> Owner(e, null, hidden = true, unsure = saying.any { it.inactive != e.inactive }) }
    // a text that clears its semantics is still an element, just large enough for its one line
    val hiding = filter { e -> e.clears && RectF(e.box).apply { inset(-2f, -2f) }.let { it.contains(x, y) && it.left <= box.left && it.right >= box.right } && e.box.height() <= 2.2f * box.height() }
    if (hiding.isNotEmpty()) return hiding.minBy { it.box.width() * it.box.height() }.let { e -> Owner(e, null, hidden = true, unsure = hiding.any { it.inactive != e.inactive }) }
    return Owner(null, null, unsure = any { it.inactive && RectF.intersects(it.box, box) })
}
