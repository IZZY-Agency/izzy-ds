package agency.izzy.ds.kit

import android.graphics.Bitmap
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Picture
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Region
import android.graphics.Shader
import android.graphics.fonts.Font
import java.lang.invoke.MethodHandles
import java.lang.invoke.MethodType
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * What a [TextCanvas] draws for a run of text: the run itself, nothing, or its letters with hard edges and at least a pixel
 * wide: in the paint they have ([LETTERS]), whose pixels then hold exactly the colour the text has there after every fade
 * and veil, or in [BLACK] and in [WHITE], which differ exactly where the text can be seen.
 */
internal enum class TextAs { ITSELF, NOTHING, LETTERS, BLACK, WHITE }

/**
 * One call that painted text. [box], from its ascent to its descent, and [start], where the letter at [first] stands on the
 * baseline, are in the pixels of the canvas, uncut by any clip. [scale]: what the layers around it do to [textSize].
 * [cells]: the left and the right edge of the place of each letter, one after the other, of a run that is measured. [letters]:
 * the box of its ink, uncut too. [layer]: the innermost layer it is drawn in, 0 for none. [sheer]: its own paint, or a mask,
 * can let through what lies under its letters. [cut]: a clip, or the edge of the screen, takes a part of its ink.
 * [clear]: nothing of it can show, by its layer, its clip or its paint. [stroked]: its letters are drawn as lines, as an outline is.
 */
internal class Run(val text: String, val box: RectF, val start: PointF, val first: Int, val textSize: Float, val scale: Float, val xHeight: Float, val problem: NotMeasured?, val cells: FloatArray = FloatArray(0), val letters: RectF = RectF(), val layer: Int = 0, val sheer: Boolean = false, val cut: Boolean = false, val clear: Boolean = false, val stroked: Boolean = false) {
    val em get() = textSize * scale

    /** Whether it can't be told from the order they are drawn in which of the two people see where their letters meet. */
    fun mixesWith(other: Run) = !clear && !other.clear && (sheer || other.sheer || layer != other.layer) && !letters.isEmpty && !other.letters.isEmpty && RectF.intersects(within(letters), within(other.letters))

    /** Whether one of the two is the other's outline by the way they are drawn, whatever the pixels show of it: whole, of the same text and at the same place. */
    fun outlines(other: Run) = stroked != other.stroked && text == other.text && em == other.em && !cut && !other.cut && abs(start.x - other.start.x) < 0.5f && abs(start.y - other.start.y) < 0.5f
    private fun within(box: RectF) = RectF(box).apply { inset(min(1f, width() / 4), min(1f, height() / 4)) } // letters side by side touch
}

/** A character a layout draws in the place of the ones it cut: the ellipsis, and what fills the rest of its place. */
internal fun standsForCut(c: Char) = c == '\u2026' || c == '\uFEFF'

/** Marks that are never drawn, such as those that turn the direction of the text around them. */
internal fun isMark(c: Char) = c.category == CharCategory.FORMAT || c.category == CharCategory.CONTROL

/** No character below these is an emoji; what is one is read from the drawing. */
internal fun mayHoldEmoji(text: String) = text.any { it.code >= 0x2030 || it.code == 0xA9 || it.code == 0xAE }

/**
 * A canvas that sees each piece of text. The letters of the run with the index i are drawn a second time on [ids], in the
 * colour i + 1 and within the same clip, so that each pixel of them is known to be that run's. [only]: the one run that is
 * drawn as [drawAs] says, and all others are drawn themselves. [marked] is told the index of each run as soon as its letters
 * are on [ids], before a later text can lie over them.
 */
internal class TextCanvas(bitmap: Bitmap, private val drawAs: TextAs, private val ids: Canvas? = null, private val only: Int? = null, private val marked: (Int) -> Unit = {}) : Canvas(bitmap) {
    val runs = mutableListOf<Run>()
    private val filtered = ArrayDeque<Int>() // the save counts of the open layers that have a colour filter
    private val layers = ArrayDeque<Pair<Int, Int>>() // those of all open layers, each with its number
    private var layersMade = 0
    private val masks = ArrayDeque<Int>() // those a shader clips in
    private val shapes = ArrayDeque<Shape>() // the clips that are open and that [getClipBounds] tells only the bounds of

    /** What a clip leaves, or takes away ([out]), in the canvas's own pixels, and the save count it was made in. */
    private class Shape(val count: Int, val path: Path, val out: Boolean)
    private var within = false // a call of the platform's own text drawing, which can call this canvas again

    private fun layer(count: Int, paint: Paint?): Int = count.also {
        if (paint?.colorFilter != null) filtered.addLast(it)
        layers.addLast(it to ++layersMade)
    }
    override fun saveLayerAlpha(bounds: RectF?, alpha: Int): Int = layer(super.saveLayerAlpha(bounds, alpha), null)
    override fun saveLayerAlpha(left: Float, top: Float, right: Float, bottom: Float, alpha: Int): Int = layer(super.saveLayerAlpha(left, top, right, bottom, alpha), null)
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun saveLayerAlpha(bounds: RectF?, alpha: Int, saveFlags: Int): Int = layer(super.saveLayerAlpha(bounds, alpha, saveFlags), null)
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun saveLayerAlpha(left: Float, top: Float, right: Float, bottom: Float, alpha: Int, saveFlags: Int): Int = layer(super.saveLayerAlpha(left, top, right, bottom, alpha, saveFlags), null)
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
        while (layers.isNotEmpty() && layers.last().first >= saveCount) layers.removeLast()
        while (shapes.isNotEmpty() && shapes.last().count > saveCount) shapes.removeLast()
        while (masks.isNotEmpty() && masks.last() > saveCount) masks.removeLast()
        if (ids != null && ids.saveCount > saveCount) ids.restoreToCount(saveCount)
    }

    /**
     * Clips the canvas of the ids as this one was: a run has only the pixels its clip leaves it. The layers opened since the
     * last clip are opened there first, so that the clip ends with its own.
     */
    private inline fun clipped(result: Boolean, clip: (Canvas) -> Unit): Boolean {
        if (ids != null) {
            while (ids.saveCount < saveCount) ids.save()
            ids.setMatrix(here())
            clip(ids)
        }
        return result
    }
    private fun shape(path: Path, out: Boolean = false) {
        if (drawAs == TextAs.ITSELF) shapes.addLast(Shape(saveCount, Path(path).apply { transform(here()) }, out))
    }
    private fun without(rect: RectF) = shape(Path().apply { addRect(rect, Path.Direction.CW) }, out = true)

    override fun clipRect(rect: RectF): Boolean = clipped(super.clipRect(rect)) { it.clipRect(rect) }
    override fun clipRect(rect: Rect): Boolean = clipped(super.clipRect(rect)) { it.clipRect(rect) }
    override fun clipRect(left: Float, top: Float, right: Float, bottom: Float): Boolean = clipped(super.clipRect(left, top, right, bottom)) { it.clipRect(left, top, right, bottom) }
    override fun clipRect(left: Int, top: Int, right: Int, bottom: Int): Boolean = clipped(super.clipRect(left, top, right, bottom)) { it.clipRect(left, top, right, bottom) }
    override fun clipOutRect(rect: RectF): Boolean = clipped(super.clipOutRect(rect)) { it.clipOutRect(rect) }.also { without(rect) }
    override fun clipOutRect(rect: Rect): Boolean = clipped(super.clipOutRect(rect)) { it.clipOutRect(rect) }.also { without(RectF(rect)) }
    override fun clipOutRect(left: Float, top: Float, right: Float, bottom: Float): Boolean = clipped(super.clipOutRect(left, top, right, bottom)) { it.clipOutRect(left, top, right, bottom) }.also { without(RectF(left, top, right, bottom)) }
    override fun clipOutRect(left: Int, top: Int, right: Int, bottom: Int): Boolean = clipped(super.clipOutRect(left, top, right, bottom)) { it.clipOutRect(left, top, right, bottom) }.also { without(RectF(left.toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat())) }
    override fun clipPath(path: Path): Boolean = clipped(super.clipPath(path)) { it.clipPath(path) }.also { shape(path) }
    override fun clipOutPath(path: Path): Boolean = clipped(super.clipOutPath(path)) { it.clipOutPath(path) }.also { shape(path, out = true) }

    // A shader can clip to a part of each pixel, which the ids can't say: what is drawn within is not measured.
    override fun clipShader(shader: Shader) {
        super.clipShader(shader)
        masks.addLast(saveCount)
    }
    override fun clipOutShader(shader: Shader) {
        super.clipOutShader(shader)
        masks.addLast(saveCount)
    }

    // what Compose clips with
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun clipRect(rect: RectF, op: Region.Op): Boolean = clipped(super.clipRect(rect, op)) { it.clipRect(rect, op) }.also { if (op == Region.Op.DIFFERENCE) without(rect) }
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun clipRect(rect: Rect, op: Region.Op): Boolean = clipped(super.clipRect(rect, op)) { it.clipRect(rect, op) }.also { if (op == Region.Op.DIFFERENCE) without(RectF(rect)) }
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun clipRect(left: Float, top: Float, right: Float, bottom: Float, op: Region.Op): Boolean = clipped(super.clipRect(left, top, right, bottom, op)) { it.clipRect(left, top, right, bottom, op) }.also { if (op == Region.Op.DIFFERENCE) without(RectF(left, top, right, bottom)) }
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun clipPath(path: Path, op: Region.Op): Boolean = clipped(super.clipPath(path, op)) { it.clipPath(path, op) }.also { shape(path, out = op == Region.Op.DIFFERENCE) }

    @Suppress("DEPRECATION")
    private fun here(): Matrix = matrix

    /** The run whose left edge is [x] in both directions. */
    private fun runOf(text: String, x: Float, y: Float, rtl: Boolean, paint: Paint, advance: Float): Run {
        val m = here()
        val v = FloatArray(9).also { m.getValues(it) }
        val upright = v[Matrix.MSKEW_X] == 0f && v[Matrix.MSKEW_Y] == 0f && v[Matrix.MPERSP_0] == 0f && v[Matrix.MPERSP_1] == 0f
        val first = text.indices.firstOrNull { !text[it].isWhitespace() && !standsForCut(text[it]) && !isMark(text[it]) } ?: 0
        fun edge(i: Int) = paint.getRunAdvance(text, 0, text.length, 0, text.length, rtl, i).let { if (rtl) x + advance - it else x + it }
        val start = floatArrayOf(min(edge(first), edge(first + 1)), y).also { m.mapPoints(it) }
        val letter = Rect().also { paint.getTextBounds("x", 0, 1, it) }
        val scale = min(abs(v[Matrix.MSCALE_X]), abs(v[Matrix.MSCALE_Y]))
        val problem = when {
            filtered.isNotEmpty() || paint.colorFilter != null -> NotMeasured.COLOUR_FILTER
            !upright -> NotMeasured.ROTATED
            masks.isNotEmpty() -> NotMeasured.MASKED
            paint.shadowLayerRadius > 0f && Color.alpha(paint.shadowLayerColor) > 0 -> NotMeasured.SHADOW
            else -> null
        }
        val cells = if (problem == null && drawAs == TextAs.ITSELF) cellsOf(text, x, rtl, paint, advance) else FloatArray(0)
        // no call gives the bounds of letters that are drawn from right to left, so their places say how far they reach
        val ink = Rect().also { paint.getTextBounds(text, 0, text.length, it) }.let { b -> RectF(cells.minOrNull() ?: x, y + b.top, cells.maxOrNull() ?: (x + advance), y + b.bottom) }
        if (paint.style != Paint.Style.FILL) ink.inset(-paint.strokeWidth / 2, -paint.strokeWidth / 2)
        return Run(
            text, RectF(x, y + paint.fontMetrics.ascent, x + advance, y + paint.fontMetrics.descent).also { m.mapRect(it) }, PointF(start[0], start[1]), first,
            paint.textSize, scale, (if (letter.isEmpty) paint.textSize / 2 else -letter.top.toFloat()) * scale, problem,
            cells = FloatArray(cells.size).also { out ->
                for (i in cells.indices step 2) floatArrayOf(cells[i], 0f, cells[i + 1], 0f).let { m.mapPoints(it); out[i] = min(it[0], it[2]); out[i + 1] = max(it[0], it[2]) }
            },
            letters = RectF(ink).also { m.mapRect(it) }, layer = layers.lastOrNull()?.second ?: 0,
            sheer = masks.isNotEmpty() || paint.alpha < 255 || paint.shader != null || paint.blendMode.let { it != null && it != BlendMode.SRC_OVER },
            cut = drawAs == TextAs.ITSELF && isCut(ink, m), clear = isClear(paint), stroked = paint.style != Paint.Style.FILL,
        )
    }

    /** A layer with an alpha of 0, as a clip that leaves nothing, has no pixel to draw to. */
    private fun isClear(paint: Paint) = clipBounds.isEmpty ||
        paint.alpha == 0 && paint.shadowLayerRadius == 0f && paint.colorFilter == null && filtered.isEmpty() && paint.blendMode.let { it == null || it == BlendMode.SRC_OVER }

    /** Whether a clip that is open takes a part of the box [ink]. */
    private fun isCut(ink: RectF, m: Matrix): Boolean {
        if (ink.isEmpty) return false
        val left = clipBounds
        if (ink.left < left.left || ink.top < left.top || ink.right > left.right || ink.bottom > left.bottom) return true
        val box = Path().apply { addRect(ink, Path.Direction.CW); transform(m) }
        return shapes.any { s -> !Path().apply { op(box, s.path, if (s.out) Path.Op.INTERSECT else Path.Op.DIFFERENCE) }.isEmpty }
    }

    /** Where each letter of a run stands. What is drawn as one, such as a letter with its accent or a ligature, is one: only its first character takes room. */
    private fun cellsOf(text: String, x: Float, rtl: Boolean, paint: Paint, advance: Float): FloatArray {
        val wide = FloatArray(text.length)
        paint.getTextRunAdvances(text.toCharArray(), 0, text.length, 0, text.length, rtl, wide, 0)
        val out = mutableListOf<Float>()
        var at = 0f
        for (i in text.indices) {
            val from = at
            at += wide[i]
            if (wide[i] == 0f || text[i].isWhitespace() || isMark(text[i])) continue
            out += if (rtl) x + advance - at else x + from
            out += if (rtl) x + advance - from else x + at
        }
        return out.toFloatArray()
    }

    /** [paint] for letters with hard edges, in [colour] alone when there is one. An emoji has no outline to widen. */
    private fun letters(paint: Paint, text: String, colour: Int?) = Paint(paint).apply {
        clearShadowLayer()
        isAntiAlias = false
        isUnderlineText = false
        isStrikeThruText = false
        if (!mayHoldEmoji(text)) {
            strokeWidth = if (style == Paint.Style.FILL) HAIR / scaleHere() else strokeWidth + HAIR / scaleHere()
            if (style == Paint.Style.FILL) style = Paint.Style.FILL_AND_STROKE
        }
        if (colour != null) {
            val opacity = alpha
            shader = null
            color = colour
            alpha = opacity
        }
    }
    private fun scaleHere() = here().mapRadius(1f).takeIf { it > 0f } ?: 1f

    /** Notes the run, and has it drawn with [draw], as this canvas draws text, and with [mark] on the canvas of the ids. */
    private inline fun text(text: String, x: Float, y: Float, rtl: Boolean, paint: Paint, advance: Float, mark: (Canvas, Paint) -> Unit, draw: (Paint) -> Unit) {
        if (within) return draw(paint)
        if (text.isBlank()) return
        val run = runOf(text, x, y, rtl, paint, advance)
        runs += run
        within = true
        try {
            when (if (only == null || only == runs.size - 1) drawAs else TextAs.ITSELF) {
                TextAs.ITSELF -> draw(paint)
                TextAs.NOTHING -> Unit
                TextAs.LETTERS -> {
                    draw(letters(paint, text, null))
                    if (ids != null && !run.clear) {
                        ids.setMatrix(here())
                        mark(ids, letters(paint, text, runs.size).apply { alpha = 255; colorFilter = null; xfermode = null })
                        marked(runs.size - 1)
                    }
                }
                TextAs.BLACK -> draw(letters(paint, text, Color.BLACK))
                TextAs.WHITE -> draw(letters(paint, text, Color.WHITE))
            }
        } finally {
            within = false
        }
    }

    /** Text this canvas does not measure is left in every drawing, as a picture would be; [text] is empty when it can't be read. */
    private fun unmeasured(text: String, size: Float, problem: NotMeasured) {
        if (within) return
        val box = RectF(clipBounds).also { here().mapRect(it) }
        runs += Run(text, box, PointF(box.left, box.top), 0, size, 1f, size / 2, problem)
    }

    override fun drawTextRun(text: CharSequence, start: Int, end: Int, contextStart: Int, contextEnd: Int, x: Float, y: Float, isRtl: Boolean, paint: Paint) =
        text(
            text.subSequence(start, end).toString(), x, y, isRtl, paint, paint.getRunAdvance(text, start, end, contextStart, contextEnd, isRtl, end),
            { c, p -> c.drawTextRun(text, start, end, contextStart, contextEnd, x, y, isRtl, p) },
        ) { super.drawTextRun(text, start, end, contextStart, contextEnd, x, y, isRtl, it) }
    override fun drawTextRun(text: CharArray, index: Int, count: Int, contextIndex: Int, contextCount: Int, x: Float, y: Float, isRtl: Boolean, paint: Paint) =
        text(
            String(text, index, count), x, y, isRtl, paint, paint.getRunAdvance(text, index, index + count, contextIndex, contextIndex + contextCount, isRtl, index + count),
            { c, p -> c.drawTextRun(text, index, count, contextIndex, contextCount, x, y, isRtl, p) },
        ) { super.drawTextRun(text, index, count, contextIndex, contextCount, x, y, isRtl, it) }
    override fun drawTextRun(text: android.graphics.text.MeasuredText, start: Int, end: Int, contextStart: Int, contextEnd: Int, x: Float, y: Float, isRtl: Boolean, paint: Paint) {
        unmeasured("", paint.textSize, NotMeasured.GLYPHS)
        super.drawTextRun(text, start, end, contextStart, contextEnd, x, y, isRtl, paint)
    }

    private fun aligned(x: Float, paint: Paint, advance: Float) = when (paint.textAlign) {
        Paint.Align.CENTER -> x - advance / 2
        Paint.Align.RIGHT -> x - advance
        else -> x
    }
    override fun drawText(text: String, x: Float, y: Float, paint: Paint) = paint.measureText(text).let { wide ->
        text(text, aligned(x, paint, wide), y, false, paint, wide, { c, p -> c.drawText(text, x, y, p) }) { super.drawText(text, x, y, it) }
    }
    override fun drawText(text: String, start: Int, end: Int, x: Float, y: Float, paint: Paint) = paint.measureText(text, start, end).let { wide ->
        text(text.substring(start, end), aligned(x, paint, wide), y, false, paint, wide, { c, p -> c.drawText(text, start, end, x, y, p) }) { super.drawText(text, start, end, x, y, it) }
    }
    override fun drawText(text: CharSequence, start: Int, end: Int, x: Float, y: Float, paint: Paint) = paint.measureText(text, start, end).let { wide ->
        text(text.subSequence(start, end).toString(), aligned(x, paint, wide), y, false, paint, wide, { c, p -> c.drawText(text, start, end, x, y, p) }) { super.drawText(text, start, end, x, y, it) }
    }
    override fun drawText(text: CharArray, index: Int, count: Int, x: Float, y: Float, paint: Paint) = paint.measureText(text, index, count).let { wide ->
        text(String(text, index, count), aligned(x, paint, wide), y, false, paint, wide, { c, p -> c.drawText(text, index, count, x, y, p) }) { super.drawText(text, index, count, x, y, it) }
    }
    override fun drawTextOnPath(text: String, path: Path, hOffset: Float, vOffset: Float, paint: Paint) {
        if (text.isNotBlank()) unmeasured(text, paint.textSize, NotMeasured.PATH)
        super.drawTextOnPath(text, path, hOffset, vOffset, paint)
    }
    override fun drawTextOnPath(text: CharArray, index: Int, count: Int, path: Path, hOffset: Float, vOffset: Float, paint: Paint) {
        String(text, index, count).let { if (it.isNotBlank()) unmeasured(it, paint.textSize, NotMeasured.PATH) }
        super.drawTextOnPath(text, index, count, path, hOffset, vOffset, paint)
    }
    override fun drawGlyphs(glyphIds: IntArray, glyphIdOffset: Int, positions: FloatArray, positionOffset: Int, glyphCount: Int, font: Font, paint: Paint) {
        unmeasured("", paint.textSize, NotMeasured.GLYPHS)
        super.drawGlyphs(glyphIds, glyphIdOffset, positions, positionOffset, glyphCount, font, paint)
    }

    /**
     * Overrides Canvas's own method of this name, which is not in the SDK. A [Picture] replays what it recorded, text
     * too, inside the platform: `Picture.draw`, which every `drawPicture` ends in, asks the canvas for this and for nothing
     * else, so this is where a recording is seen.
     */
    @Suppress("unused")
    fun getNativeCanvasWrapper(): Long {
        if (Throwable().stackTrace.any { it.className == Picture::class.java.name }) unmeasured("", 0f, NotMeasured.RECORDING)
        return MethodHandles.lookup()
            .findSpecial(Canvas::class.java, "getNativeCanvasWrapper", MethodType.methodType(Long::class.javaPrimitiveType), TextCanvas::class.java)
            .invokeWithArguments(this) as Long
    }

    private companion object {
        /** What hard-edged letters gain in width, in pixels: a stem thinner than one would leave gaps, and could be missed. */
        const val HAIR = 0.5f
    }
}
