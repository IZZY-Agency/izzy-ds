package agency.izzy.ds.kit

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.fonts.Font
import android.os.Build
import android.util.DisplayMetrics
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.TextView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.isSpecified
import java.io.File
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/*
 * The contrast of a unit's text as it is drawn (issue #167). After the capture the unit's windows are drawn again, in
 * software, through a canvas that sees each piece of text: once as they are; once without the text, which gives the exact
 * background; once with every piece replaced by a filled block of its own paint, which gives its colour after every fade
 * and veil; and once each with black and with white blocks, which differ exactly where the text is visible.
 */

/** What a [TextCanvas] draws for a piece of text. */
private enum class TextAs { ITSELF, NOTHING, BLOCK, BLACK_BLOCK, WHITE_BLOCK, BLACK_TEXT, WHITE_TEXT }

/**
 * One call that painted text, in the window's pixels. [band]: from its baseline up to the height of an x; [gaps]: where the
 * spaces at its two ends are; [cells]: where each character is, for a text that may hold an emoji.
 */
private class Piece(val text: String, val box: RectF, val band: RectF, val gaps: List<ClosedFloatingPointRange<Float>>, val cells: List<ClosedFloatingPointRange<Float>>, val textSize: Float, val scale: Float, val problem: NotMeasured?)

/** No character below these is an emoji; what is one is read from the drawing. */
private fun mayHoldEmoji(text: String) = text.any { it.code >= 0x2030 || it.code == 0xA9 || it.code == 0xAE }

private class TextCanvas(bitmap: Bitmap, private val drawAs: TextAs) : Canvas(bitmap) {
    val pieces = mutableListOf<Piece>()
    private val filtered = ArrayDeque<Int>() // the save counts of the open layers that have a colour filter

    private fun layer(count: Int, paint: Paint?): Int = count.also { if (paint?.colorFilter != null) filtered.addLast(it) }
    override fun saveLayer(bounds: RectF?, paint: Paint?): Int = layer(super.saveLayer(bounds, paint), paint)
    override fun saveLayer(left: Float, top: Float, right: Float, bottom: Float, paint: Paint?): Int = layer(super.saveLayer(left, top, right, bottom, paint), paint)
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun saveLayer(bounds: RectF?, paint: Paint?, saveFlags: Int): Int = layer(super.saveLayer(bounds, paint, saveFlags), paint)
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun saveLayer(left: Float, top: Float, right: Float, bottom: Float, paint: Paint?, saveFlags: Int): Int = layer(super.saveLayer(left, top, right, bottom, paint, saveFlags), paint)
    override fun restore() {
        super.restore()
        closed()
    }
    override fun restoreToCount(saveCount: Int) {
        super.restoreToCount(saveCount)
        closed()
    }
    private fun closed() {
        while (filtered.isNotEmpty() && filtered.last() >= saveCount) filtered.removeLast()
    }

    /** Records a piece whose left edge is [x] in both directions, and says with which paint its letters are drawn, if at all. */
    private fun piece(text: String, x: Float, y: Float, rtl: Boolean, paint: Paint, advance: Float): Paint? {
        val metrics = paint.fontMetrics
        val box = RectF(x, y + metrics.ascent, x + advance, y + metrics.descent)
        val letter = Rect().also { paint.getTextBounds("x", 0, 1, it) }
        val height = if (letter.isEmpty) -metrics.ascent / 2 else -letter.top.toFloat()
        if (text.isNotBlank()) {
            @Suppress("DEPRECATION") val m = matrix
            fun mapped(r: RectF) = RectF(r).also { m.mapRect(it) }
            val v = FloatArray(9).also { m.getValues(it) }
            val upright = v[Matrix.MSKEW_X] == 0f && v[Matrix.MSKEW_Y] == 0f && v[Matrix.MPERSP_0] == 0f && v[Matrix.MPERSP_1] == 0f
            fun edge(i: Int) = paint.getRunAdvance(text, 0, text.length, 0, text.length, rtl, i).let { if (rtl) x + advance - it else x + it }
            fun cell(i: Int): ClosedFloatingPointRange<Float> {
                val (a, b) = listOf(edge(i), edge(i + 1)).sorted()
                return mapped(RectF(a, box.top, b, box.bottom)).let { it.left..it.right }
            }
            val ends = text.indices.filter { it < text.length - text.trimStart().length || it >= text.trimEnd().length }
            val problem = when {
                filtered.isNotEmpty() || paint.colorFilter != null -> NotMeasured.COLOUR_FILTER
                !upright -> NotMeasured.ROTATED
                paint.shadowLayerRadius > 0f && Color.alpha(paint.shadowLayerColor) > 0 -> NotMeasured.SHADOW
                else -> null
            }
            pieces += Piece(text, mapped(box), mapped(RectF(x, y - height, x + advance, y)), ends.map(::cell), if (mayHoldEmoji(text)) text.indices.map(::cell) else emptyList(), paint.textSize, min(abs(v[Matrix.MSCALE_X]), abs(v[Matrix.MSCALE_Y])), problem)
        }
        fun plain(colour: Int?) = Paint(paint).apply {
            clearShadowLayer()
            if (colour != null) {
                val opacity = alpha
                shader = null
                color = colour
                alpha = opacity
            }
        }
        val colour = when (drawAs) {
            TextAs.BLACK_BLOCK, TextAs.BLACK_TEXT -> Color.BLACK
            TextAs.WHITE_BLOCK, TextAs.WHITE_TEXT -> Color.WHITE
            else -> null
        }
        return when (drawAs) {
            TextAs.ITSELF -> paint
            TextAs.NOTHING -> null
            TextAs.BLACK_TEXT, TextAs.WHITE_TEXT -> plain(colour)
            else -> null.also {
                drawRect(box, plain(colour).apply { style = Paint.Style.FILL; isAntiAlias = false; isUnderlineText = false; isStrikeThruText = false })
            }
        }
    }

    /** Text this canvas does not measure is left in every drawing, as a picture would be. */
    private fun unmeasured(text: String, paint: Paint, problem: NotMeasured) {
        if (text.isBlank()) return
        val box = RectF(clipBounds).also { @Suppress("DEPRECATION") matrix.mapRect(it) }
        pieces += Piece(text, box, box, emptyList(), emptyList(), paint.textSize, 1f, problem)
    }

    override fun drawTextRun(text: CharSequence, start: Int, end: Int, contextStart: Int, contextEnd: Int, x: Float, y: Float, isRtl: Boolean, paint: Paint) {
        val p = piece(text.subSequence(start, end).toString(), x, y, isRtl, paint, paint.getRunAdvance(text, start, end, contextStart, contextEnd, isRtl, end))
        if (p != null) super.drawTextRun(text, start, end, contextStart, contextEnd, x, y, isRtl, p)
    }
    override fun drawTextRun(text: CharArray, index: Int, count: Int, contextIndex: Int, contextCount: Int, x: Float, y: Float, isRtl: Boolean, paint: Paint) {
        val p = piece(String(text, index, count), x, y, isRtl, paint, paint.getRunAdvance(text, index, index + count, contextIndex, contextIndex + contextCount, isRtl, index + count))
        if (p != null) super.drawTextRun(text, index, count, contextIndex, contextCount, x, y, isRtl, p)
    }

    private fun aligned(x: Float, paint: Paint, advance: Float) = when (paint.textAlign) {
        Paint.Align.CENTER -> x - advance / 2
        Paint.Align.RIGHT -> x - advance
        else -> x
    }
    override fun drawText(text: String, x: Float, y: Float, paint: Paint) {
        val wide = paint.measureText(text)
        piece(text, aligned(x, paint, wide), y, false, paint, wide)?.let { super.drawText(text, x, y, it) }
    }
    override fun drawText(text: String, start: Int, end: Int, x: Float, y: Float, paint: Paint) {
        val wide = paint.measureText(text, start, end)
        piece(text.substring(start, end), aligned(x, paint, wide), y, false, paint, wide)?.let { super.drawText(text, start, end, x, y, it) }
    }
    override fun drawText(text: CharSequence, start: Int, end: Int, x: Float, y: Float, paint: Paint) {
        val wide = paint.measureText(text, start, end)
        piece(text.subSequence(start, end).toString(), aligned(x, paint, wide), y, false, paint, wide)?.let { super.drawText(text, start, end, x, y, it) }
    }
    override fun drawText(text: CharArray, index: Int, count: Int, x: Float, y: Float, paint: Paint) {
        val wide = paint.measureText(text, index, count)
        piece(String(text, index, count), aligned(x, paint, wide), y, false, paint, wide)?.let { super.drawText(text, index, count, x, y, it) }
    }
    override fun drawTextOnPath(text: String, path: Path, hOffset: Float, vOffset: Float, paint: Paint) {
        unmeasured(text, paint, NotMeasured.PATH)
        super.drawTextOnPath(text, path, hOffset, vOffset, paint)
    }
    override fun drawTextOnPath(text: CharArray, index: Int, count: Int, path: Path, hOffset: Float, vOffset: Float, paint: Paint) {
        unmeasured(String(text, index, count), paint, NotMeasured.PATH)
        super.drawTextOnPath(text, index, count, path, hOffset, vOffset, paint)
    }
    override fun drawGlyphs(glyphIds: IntArray, glyphIdOffset: Int, positions: FloatArray, positionOffset: Int, glyphCount: Int, font: Font, paint: Paint) {
        unmeasured("$glyphCount glyphs", paint, NotMeasured.GLYPHS)
        super.drawGlyphs(glyphIds, glyphIdOffset, positions, positionOffset, glyphCount, font, paint)
    }
}

/** A drawing's pixels, row by row. */
private class Pixels(val width: Int, val height: Int, val argb: IntArray) {
    operator fun get(x: Int, y: Int) = argb[y * width + x]
}
private fun Bitmap.pixels() = Pixels(width, height, IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) })

/** An element of the semantics tree ([node]) or a [view], in the window's pixels, and the [text] it shows itself. */
private class Element(val box: RectF, val name: String, val inactive: Boolean, val layout: TextLayoutResult?, val text: String, val node: SemanticsNode?, val view: View?) {
    /** Whether [piece] is of its own text. A line that was cut ends in an ellipsis, which the text itself does not have. */
    fun says(piece: String): Boolean = text.contains(piece) || piece.substringBefore('\u2026').trim().let { it.isNotEmpty() && it.length < piece.length && text.contains(it) }
}

private fun elementsOf(root: View): List<Element> {
    fun views(v: View): Sequence<View> = sequence {
        yield(v)
        if (v is ViewGroup) for (i in 0 until v.childCount) yieldAll(views(v.getChildAt(i)))
    }
    val out = mutableListOf<Element>()
    for (v in views(root)) {
        val at = IntArray(2).also { v.getLocationInWindow(it) }
        if (v !is ViewRootForTest) {
            val off = generateSequence(v) { it.parent as? View }.any { !it.isEnabled }
            out += Element(RectF(at[0].toFloat(), at[1].toFloat(), at[0] + v.width.toFloat(), at[1] + v.height.toFloat()), v.javaClass.simpleName, off, null, (v as? TextView)?.text?.toString().orEmpty(), null, v)
            continue
        }
        fun walk(n: SemanticsNode, role: String?, off: Boolean) {
            val b = n.boundsInRoot
            val inactive = off || n.config.getOrNull(SemanticsProperties.Disabled) != null
            val name = n.config.getOrNull(SemanticsProperties.TestTag) ?: n.config.getOrNull(SemanticsProperties.Role)?.toString() ?: role
            val layout = layoutOf(n)
            out += Element(RectF(b.left + at[0], b.top + at[1], b.right + at[0], b.bottom + at[1]), name ?: "text", inactive, layout, layout?.layoutInput?.text?.text.orEmpty(), n, null)
            for (c in n.children) walk(c, name, inactive)
        }
        walk(v.semanticsOwner.unmergedRootSemanticsNode, null, false)
    }
    return out
}

/** The element a piece belongs to: one that says the same words before any other, then the smallest, then the one on top. */
private fun List<Element>.of(p: Piece): Element? =
    withIndex().filter { (_, e) -> e.box.contains(p.band.centerX(), p.band.centerY()) }
        .minWithOrNull(compareBy({ if (it.value.says(p.text)) 0 else 1 }, { it.value.box.width() * it.value.box.height() }, { -it.index }))?.value

/** The lightest weight the layout gives any of the places where it says [text]; null when it says it nowhere. */
private fun TextLayoutResult.weightOf(text: String): Int? {
    val all = layoutInput.text
    val base = layoutInput.style.fontWeight ?: FontWeight.Normal
    return generateSequence(all.text.indexOf(text)) { all.text.indexOf(text, it + 1) }.takeWhile { it >= 0 }.flatMap { from ->
        (from until from + text.length).asSequence().filter { !all.text[it].isWhitespace() }.map { i ->
            all.spanStyles.lastOrNull { i in it.start until it.end && it.item.fontWeight != null }?.item?.fontWeight ?: base
        }
    }.minOfOrNull { it.weight }
}

/**
 * The size in sp as declared. A piece says only the pixels it was drawn at; undoing the user's font scale gives the
 * declared sp. For a size declared in dp, which does not follow that scale, this is less than the truth, and the drawn dp
 * bound it where the scale makes text smaller: the size is never larger than the declared one. A layout has its own
 * density where an app changes it.
 */
private fun declaredSp(p: Piece, metrics: DisplayMetrics, fontScale: Float, layout: TextLayoutResult?): Double {
    val sp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) TypedValue.convertPixelsToDimension(TypedValue.COMPLEX_UNIT_SP, p.textSize, metrics) else p.textSize / metrics.density / fontScale
    val own = layout?.layoutInput?.density?.run { p.textSize.toSp().takeIf { it.isSpecified }?.value }
    val size = minOf(p.textSize / metrics.density, sp, own ?: Float.MAX_VALUE) * p.scale
    return (size * 100.0).roundToInt() / 100.0
}

private fun linear(channel: Int): Double = (channel / 255.0).let { if (it <= 0.04045) it / 12.92 else ((it + 0.055) / 1.055).pow(2.4) }
private val LINEAR = DoubleArray(256) { linear(it) }
private fun luminance(c: Int) = 0.2126 * LINEAR[Color.red(c)] + 0.7152 * LINEAR[Color.green(c)] + 0.0722 * LINEAR[Color.blue(c)]
private fun contrast(a: Int, b: Int): Double {
    val x = luminance(a)
    val y = luminance(b)
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}
private fun hex(c: Int) = "#%06x".format(java.util.Locale.ROOT, c and 0xffffff)

/** A pair of colours and its ratio. */
private class Colours(val ratio: Double, val foreground: Int, val background: Int)

/** A patch narrower than this part of an em may be weak: a text cursor and a rule are, half a letter is not. */
private const val PATCH_EM = 0.25f

/**
 * Where Roborazzi puts each window in its capture (1.77.0, capture.kt, `resolveWindowRects`): by its gravity, a popup
 * inside its parent. Robolectric itself reports every dialog at 0,0.
 */
private fun placesOf(windows: List<View>): List<Rect> {
    val screen = Rect(0, 0, windows.first().width, windows.first().height)
    if (windows.size == 1) return listOf(screen)
    val byToken = windows.indices.mapNotNull { i -> windows[i].windowToken?.let { it to i } }.toMap()
    val places = arrayOfNulls<Rect>(windows.size)
    fun place(i: Int, open: Set<Int>): Rect = places[i] ?: Rect().also { out ->
        val p = windows[i].layoutParams as WindowManager.LayoutParams
        val inParent = p.type in WindowManager.LayoutParams.FIRST_SUB_WINDOW..WindowManager.LayoutParams.LAST_SUB_WINDOW && (p.flags and WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN) == 0
        val parent = if (inParent) byToken[p.token]?.takeIf { it != i && it !in open } else null
        Gravity.apply(p.gravity, windows[i].width, windows[i].height, parent?.let { place(it, open + i) } ?: screen, p.x, p.y, out)
        places[i] = out
    }
    return windows.indices.map { place(it, emptySet()) }
}

/** The measurement, before it is compared with the capture: that a piece's pixels ([ink]) look the same there. */
internal class DrawnText private constructor(val contrast: TextContrast, private val inks: List<IntArray>, private val whole: Pixels?, private val preview: Rect) {
    /**
     * [contrast], without the pieces that [capture] shows otherwise than they were drawn here: a blur, for one, is an
     * effect the software drawing leaves out.
     */
    fun against(capture: File?): TextContrast {
        val drawn = whole ?: return contrast
        val shot = capture?.let { BitmapFactory.decodeFile(it.path) }?.pixels()
        val at = when {
            shot == null -> null
            shot.width == drawn.width && shot.height == drawn.height -> 0 to 0
            shot.width == preview.width() && shot.height == preview.height() -> preview.left to preview.top
            else -> null
        }
        fun MeasuredText.not(why: NotMeasured, detail: String) = UnmeasuredText(text, element, window, why.id, detail)
        if (shot == null || at == null) {
            val why = if (shot == null) "there is no capture to compare the measurement with" else "the capture is ${shot.width}x${shot.height}, the screen ${drawn.width}x${drawn.height}"
            return contrast.copy(texts = emptyList(), notVerified = contrast.notVerified + contrast.texts.map { it.not(NotMeasured.NO_CAPTURE, why) })
        }
        val other = contrast.texts.indices.filter { i ->
            val differ = inks[i].count { index ->
                val x = index % drawn.width - at.first
                val y = index / drawn.width - at.second
                x in 0 until shot.width && y in 0 until shot.height && far(shot[x, y], drawn.argb[index])
            }
            differ > inks[i].size / 4
        }.toSet()
        return contrast.copy(
            texts = contrast.texts.filterIndexed { i, _ -> i !in other },
            notVerified = contrast.notVerified + other.map { contrast.texts[it].not(NotMeasured.DRAWN_DIFFERENTLY, "the capture shows this text otherwise than the measurement drew it (a blur or another effect of its layer)") },
        )
    }

    private fun far(a: Int, b: Int) = max(abs(Color.red(a) - Color.red(b)), max(abs(Color.green(a) - Color.green(b)), abs(Color.blue(a) - Color.blue(b)))) > 64

    internal companion object {
        /** Measures the text of [windows], in the order they are drawn; [preview] is the preview's own view. Never throws. */
        fun of(windows: List<View>, preview: View): DrawnText = try {
            measure(windows, preview)
        } catch (e: Exception) {
            DrawnText(TextContrast(emptyList(), listOf(UnmeasuredText("", "none", 1, NotMeasured.NOT_DRAWN.id, describe(e))), 0), emptyList(), null, Rect())
        }

        private fun measure(windows: List<View>, preview: View): DrawnText {
            val texts = mutableListOf<MeasuredText>()
            val inks = mutableListOf<IntArray>()
            val not = mutableListOf<UnmeasuredText>()
            val names = ElementNames(windows)
            val hidden = HashMap<String, Int>() // the texts drawn that no tree holds, by the name they go by
            var stray = 0
            var under = Bitmap.createBitmap(max(1, windows.first().width), max(1, windows.first().height), Bitmap.Config.ARGB_8888)
            placesOf(windows).forEachIndexed { index, place ->
                val root = windows[index]
                val params = root.layoutParams as? WindowManager.LayoutParams
                if (index > 0 && params != null && (params.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND) != 0) {
                    Canvas(under).drawColor(Color.argb((params.dimAmount * 255).toInt(), 0, 0, 0))
                }
                var pieces = emptyList<Piece>()
                fun draw(textAs: TextAs): Bitmap = under.copy(Bitmap.Config.ARGB_8888, true).also { b ->
                    val canvas = TextCanvas(b, textAs)
                    canvas.translate(place.left.toFloat(), place.top.toFloat())
                    root.draw(canvas)
                    pieces = canvas.pieces
                }
                val picture = draw(TextAs.ITSELF)
                if (pieces.isEmpty()) {
                    under = picture
                    return@forEachIndexed
                }
                val seen = Drawings(
                    itself = picture.pixels(), none = draw(TextAs.NOTHING).pixels(), block = draw(TextAs.BLOCK).pixels(),
                    black = draw(TextAs.BLACK_BLOCK).pixels(), white = draw(TextAs.WHITE_BLOCK).pixels(),
                    // only an emoji keeps its colours when the text is painted black and white
                    inks = if (pieces.none { mayHoldEmoji(it.text) }) null else draw(TextAs.BLACK_TEXT).pixels() to draw(TextAs.WHITE_TEXT).pixels(),
                )
                under = picture // from here on: every drawing above starts from what lies under this window
                val elements = elementsOf(root)
                val known = java.util.BitSet(seen.itself.argb.size)
                for (p in pieces) {
                    val element = elements.of(Piece(p.text, p.box, RectF(p.band).apply { offset(-place.left.toFloat(), -place.top.toFloat()) }, p.gaps, p.cells, p.textSize, p.scale, p.problem))
                    val name = "${element?.name ?: "none"} at ${p.box.left.roundToInt()},${p.box.top.roundToInt()} (${p.box.width().roundToInt()}x${p.box.height().roundToInt()} px)"
                    val elementName = when {
                        element == null -> null
                        !element.says(p.text) -> element.node?.let(names::ofHiddenText)?.also { hidden.merge(it.name, 1, Int::plus) }
                        element.node != null -> names.ofText(element.node)
                        else -> (element.view as? TextView)?.let(names::ofText)
                    }
                    val ink = seen.ink(p, known)
                    fun unmeasured(why: NotMeasured, detail: String) { not += UnmeasuredText(p.text, name, index + 1, why.id, detail) }
                    if (p.problem != null) {
                        // a shadowed or turned text that changes no pixel is not visible; the others may be there unseen by this comparison
                        if (ink.isNotEmpty() || (p.problem != NotMeasured.SHADOW && p.problem != NotMeasured.ROTATED)) unmeasured(p.problem, WORDS.getValue(p.problem))
                        continue
                    }
                    val columns = seen.columns(p)
                    if (columns.emoji) unmeasured(NotMeasured.EMOJI, WORDS.getValue(NotMeasured.EMOJI))
                    if (columns.weakest.isEmpty()) continue // nothing of it is visible
                    if (columns.bare) {
                        unmeasured(NotMeasured.NO_BACKGROUND, WORDS.getValue(NotMeasured.NO_BACKGROUND))
                        continue
                    }
                    val wide = min(ceil(p.textSize * p.scale * PATCH_EM).toInt(), (columns.weakest.size + 1) / 2).coerceAtLeast(1)
                    val patch = columns.weakest.windowed(wide).map { w -> w.maxBy { it.ratio } }.minBy { it.ratio }
                    val weight = element?.layout?.weightOf(p.text)
                    texts += MeasuredText(
                        p.text, name, index + 1, element?.inactive == true,
                        declaredSp(p, root.resources.displayMetrics, root.resources.configuration.fontScale, element?.layout?.takeIf { weight != null }),
                        bold = weight != null && weight >= 700, weightKnown = weight != null,
                        foreground = hex(patch.foreground), background = hex(patch.background), ratio = patch.ratio, elementName = elementName,
                    )
                    inks += ink
                }
                stray += seen.itself.argb.indices.count { seen.itself.argb[it] != seen.none.argb[it] && !known[it] }
            }
            val at = IntArray(2).also { preview.getLocationInWindow(it) }
            val named = texts.map { t -> t.copy(elementName = t.elementName?.let { it.copy(texts = it.texts + (hidden[it.name] ?: 0)) }) }
            return DrawnText(TextContrast(named, not, stray), inks, under.pixels(), Rect(at[0], at[1], at[0] + preview.width, at[1] + preview.height))
        }

        private val WORDS = mapOf(
            NotMeasured.EMOJI to "an emoji has colours of its own and is not judged",
            NotMeasured.COLOUR_FILTER to "a colour filter of its layer or its paint changes the text's colour",
            NotMeasured.SHADOW to "the text has a shadow, which can add to its contrast or take from it",
            NotMeasured.ROTATED to "the text is turned or skewed",
            NotMeasured.PATH to "the text is drawn along a path",
            NotMeasured.GLYPHS to "the text is drawn as single glyphs",
            NotMeasured.NO_BACKGROUND to "nothing opaque is drawn behind the text",
        )
    }
}

/** The columns of a piece's band where it is visible, each as its weakest quarter; [bare]: some of the background is not opaque. */
private class Columns(val weakest: List<Colours>, val emoji: Boolean, val bare: Boolean)

/** One window over the windows under it, drawn in each way. */
private class Drawings(val itself: Pixels, val none: Pixels, val block: Pixels, val black: Pixels, val white: Pixels, val inks: Pair<Pixels, Pixels>?) {
    /** The pixels [p]'s letters change; everything within a quarter of its size of its box is [known] to be its own. */
    fun ink(p: Piece, known: java.util.BitSet): IntArray {
        val m = p.textSize * p.scale * 0.25f
        val left = max(0, (p.box.left - m).toInt())
        val right = min(itself.width, (p.box.right + m).toInt() + 1)
        val out = ArrayList<Int>()
        for (y in max(0, (p.box.top - m).toInt()) until min(itself.height, (p.box.bottom + m).toInt() + 1)) {
            if (right <= left) break
            known.set(y * itself.width + left, y * itself.width + right)
            for (x in left until right) if (itself[x, y] != none[x, y]) out += y * itself.width + x
        }
        return out.toIntArray()
    }

    fun columns(p: Piece): Columns {
        val weakest = ArrayList<Colours>()
        val across = max(0, p.band.left.roundToInt()) until min(itself.width, p.band.right.roundToInt())
        var bare = false
        val rows = max(0, p.band.top.roundToInt()) until min(itself.height, p.band.bottom.roundToInt())
        val all = max(0, p.box.top.roundToInt()) until min(itself.height, p.box.bottom.roundToInt())
        val ownColours = if (inks == null || p.cells.isEmpty()) emptyList() else across.filter { x -> all.any { y -> inks.first[x, y] == inks.second[x, y] && inks.first[x, y] != none[x, y] } }
        val emoji = p.cells.filter { cell -> ownColours.any { it + 0.5f in cell } }
        for (x in across) {
            if (p.gaps.any { x + 0.5f in it } || emoji.any { x + 1f >= it.start && x.toFloat() <= it.endInclusive }) continue
            val seen = rows.filter { black[x, it] != white[x, it] }.map { y -> Colours(contrast(block[x, y], none[x, y]), block[x, y], none[x, y]) }
            if (seen.isEmpty()) continue
            if (seen.any { Color.alpha(it.background) != 255 }) bare = true
            weakest += seen.sortedBy { it.ratio }[(seen.size + 3) / 4 - 1]
        }
        return Columns(weakest, ownColours.isNotEmpty(), bare)
    }
}

internal fun drawnText(windows: List<View>, preview: View): DrawnText = DrawnText.of(windows, preview)
