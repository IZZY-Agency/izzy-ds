package agency.izzy.ds.kit

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.os.Build
import android.util.DisplayMetrics
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.TextView
import androidx.compose.ui.platform.ViewRootForTest
import java.io.File
import java.util.BitSet
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/*
 * The contrast of a unit's text as it is drawn (issue #167). After the capture the unit's windows are drawn again, in
 * software, through a canvas that sees each run of text (TextContrastCanvas.kt): as they are; without the text, which
 * gives the exact background; with the letters in hard edges, which gives their own pixels and their exact colour there;
 * and with these black and white, which differ exactly where the text can be seen. Which element a run belongs to, and so
 * its state, name, weight and size, is read from where that element lays its text out (TextOwners.kt).
 */

/**
 * The size in sp as declared: what the layout says, where the run's place in it is known. Else the drawn pixels say it;
 * undoing the user's font scale gives the declared sp. For a size declared in dp, which does not follow that scale, this
 * is less than the truth, and the drawn dp bound it where the scale makes text smaller: the size is never larger than the
 * declared one. Nothing is rounded but the noise of these divisions.
 */
private fun declaredSp(run: Run, metrics: DisplayMetrics, fontScale: Float, declared: Float?): Double {
    if (declared != null) return declared.toString().toDouble() * run.scale
    val sp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) TypedValue.convertPixelsToDimension(TypedValue.COMPLEX_UNIT_SP, run.textSize, metrics) else run.textSize / metrics.density / fontScale
    val size = min(run.textSize / metrics.density, sp).toDouble() * run.scale
    val near = (size * 100).roundToLong() / 100.0
    return if (abs(size - near) < 1e-4) near else size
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

/**
 * Whether a window at [place] leaves nothing to use on a [screen] under it: it takes the touches there. That is what makes a
 * Dialog, Material's bottom sheet and a menu modal, and a full-screen Popup too; accessibility leaves out a window whose
 * whole area others take the touches of (AccessibilityController, Android 15). A window that is not touchable lets them all
 * through, and one that is not touch modal (FLAG_NOT_FOCUSABLE implies it) those beside it.
 */
private fun WindowManager.LayoutParams.takesTheTouchesOf(screen: Rect, place: Rect): Boolean =
    (flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) == 0 &&
        ((flags and (WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)) == 0 || place.contains(screen))

/** Numbers one after the other, without an object for each: a text has tens of thousands of pixels. */
private class Ints {
    private var all = IntArray(1024)
    var size = 0
        private set
    operator fun plusAssign(n: Int) {
        if (size == all.size) all = all.copyOf(size * 2)
        all[size++] = n
    }
    operator fun get(i: Int) = all[i]
    fun toIntArray() = all.copyOf(size)
}
private inline fun IntArray.only(which: (Int) -> Boolean): IntArray = Ints().also { out -> for (n in this) if (which(n)) out += n }.toIntArray()
/** Whether they are all the same, and there is one. */
private inline fun IntArray.isEven(of: (Int) -> Int): Boolean = isNotEmpty() && of(this[0]).let { first -> all { of(it) == first } }

/**
 * Pixels of a text: [at], as y * [width] + x of the screen, with the letters' colour and the background there. Those in
 * [gaps] are no ink: they lie between two letters, where no letter has ink in the whole column, with the colour of the
 * nearest one. [beside]: where a copy of the same words is drawn around the letters, the colour of it near each pixel that
 * differs most from the letters', and the background where there is none near.
 */
private class Ink(val width: Int, var at: IntArray, var letters: IntArray, var behind: IntArray, var gaps: BitSet, var beside: IntArray?) {
    fun keep(which: (Int) -> Boolean) {
        val kept = IntArray(at.size) { it }.only(which)
        if (kept.size == at.size) return
        at = IntArray(kept.size) { at[kept[it]] }
        letters = IntArray(kept.size) { letters[kept[it]] }
        behind = IntArray(kept.size) { behind[kept[it]] }
        beside = beside?.let { all -> IntArray(kept.size) { all[kept[it]] } }
        gaps = BitSet().also { new -> kept.forEachIndexed { i, old -> if (gaps[old]) new.set(i) } }
    }
    val isEmpty get() = gaps.cardinality() == at.size

    /** Puts a colour, that may let some of them through, over each pixel. */
    inline fun veil(of: (Int) -> Int) {
        for (i in at.indices) {
            val c = of(at[i])
            if (Color.alpha(c) == 0) continue
            letters[i] = blend(c, letters[i])
            behind[i] = blend(c, behind[i])
            beside?.let { it[i] = blend(c, it[i]) }
        }
    }
}

private fun blend(over: Int, under: Int): Int {
    val a = Color.alpha(over)
    fun mix(o: Int, u: Int) = (o * a + u * (255 - a) + 127) / 255
    return Color.rgb(mix(Color.red(over), Color.red(under)), mix(Color.green(over), Color.green(under)), mix(Color.blue(over), Color.blue(under)))
}

/** A pair of colours and its ratio. */
private class Colours(val ratio: Double, val foreground: Int, val background: Int)

/**
 * A text fails where a patch of it is weak: a quarter of an em wide and a quarter of the height of an x high, in which
 * all the ink is weak. The width counts the columns that hold ink; a gap between two letters counts too where it is as weak,
 * for at most half of the patch. A text cursor is narrower than that, and a rule of 1 dp is thinner.
 * It fails too where all the ink of one letter is weak, however thin the letter is.
 *
 * All the ink of its columns makes a patch however low it is (a dash), and of a text narrower than a quarter of an em the
 * half counts. The result is the ratio that holds over the weakest patch, with the pair of colours that has it. [thin]: the
 * rows that a rule of 1 dp can touch. [cells]: where its letters stand ([Run.cells]). [outlined]: a copy of the text around it
 * ([Ink.beside]) counts as what lies beside its letters.
 */
private fun weakestPatch(ink: Ink, em: Float, xHeight: Float, thin: Int, cells: FloatArray, outlined: Boolean = false): Colours {
    val beside = if (outlined) ink.beside else null
    val ratios = DoubleArray(ink.at.size) { i -> contrast(ink.letters[i], ink.behind[i]).let { if (beside == null) it else max(it, contrast(ink.letters[i], beside[i])) } }
    fun pair(i: Int) = Colours(ratios[i], ink.letters[i], ink.behind[i])
    val levels = ratios.distinct().sorted()
    if (levels.size == 1) return pair(0)
    val left = ink.at.minOf { it % ink.width }
    val top = ink.at.minOf { it / ink.width }
    val wide = ink.at.maxOf { it % ink.width } - left + 1
    val high = ink.at.maxOf { it / ink.width } - top + 1
    fun x(i: Int) = ink.at[i] % ink.width - left
    fun y(i: Int) = ink.at[i] / ink.width - top
    val isGap = BooleanArray(wide)
    val across = IntArray((wide + 1) * high) // how much ink each row has up to each column
    for (i in ink.at.indices) if (ink.gaps[i]) isGap[x(i)] = true else across[y(i) * (wide + 1) + x(i) + 1] = 1
    for (r in 0 until high) for (c in 0 until wide) across[r * (wide + 1) + c + 1] += across[r * (wide + 1) + c]
    val filled = down(ink, wide, high, left, top) { true }
    val quarter = ceil(em / 4).toInt().coerceAtLeast(1)
    val inked = (0 until wide).count { !isGap[it] && filled[high * wide + it] > 0 }
    val need = if (inked < quarter) (inked + 1) / 2 else quarter
    val height = max(ceil(xHeight / 4).toInt(), thin + 1)

    /** Whether some patch has no pixel above [level]. */
    fun weakAt(level: Double): Boolean {
        val strong = down(ink, wide, high, left, top) { ratios[it] > level }
        fun any(sums: IntArray, c: Int, from: Int, until: Int) = sums[until * wide + c] != sums[from * wide + c]
        fun look(from: Int, until: Int, whole: Boolean): Boolean {
            var start = 0
            var count = 0
            var gaps = 0
            for (c in 0..wide) {
                if (c < wide && (!any(filled, c, from, until) || (isGap[c] && any(strong, c, from, until)))) continue
                if (c < wide && !any(strong, c, from, until)) {
                    if (isGap[c]) gaps++ else count++
                    continue
                }
                // every row of the patch holds ink of it, half as much as the patch is wide: more than the feet of the letters stand there
                if (count + min(gaps, need / 2) >= need && (whole || (from until until).all { r -> across[r * (wide + 1) + c] - across[r * (wide + 1) + start] >= (need + 1) / 2 })) return true
                start = c + 1
                count = 0
                gaps = 0
            }
            return false
        }
        return look(0, high, true) || (0..high - height).any { look(it, it + height, false) }
    }
    var low = 0
    var up = levels.size - 1
    while (low < up) {
        val middle = (low + up) / 2
        if (weakAt(levels[middle])) up = middle else low = middle + 1
    }
    val letter = weakestLetter(ink, ratios, cells)
    if (letter != null && ratios[letter] < levels[low]) return pair(letter)
    return pair(ratios.indices.filter { ratios[it] == levels[low] }.let { all -> all.firstOrNull { !ink.gaps[it] } ?: all.first() })
}

/**
 * Of the letter whose ink is the weakest as a whole, the pixel with the most contrast: the ratio that no part of it is over.
 * What a neighbour's ink reaches over into a letter's place, at its first or last column, is not the letter's.
 */
private fun weakestLetter(ink: Ink, ratios: DoubleArray, cells: FloatArray): Int? {
    val inked = BitSet()
    for (i in ink.at.indices) if (!ink.gaps[i]) inked.set(ink.at[i])
    val cellAt = IntArray(ink.width) { -1 }
    for (c in 0 until cells.size / 2) for (x in max(0, (cells[2 * c] - 0.5f).roundToInt()) until min(ink.width, (cells[2 * c + 1] - 0.5f).roundToInt())) if (cellAt[x] < 0) cellAt[x] = c
    val best = IntArray(cells.size / 2) { -1 }
    for (i in ink.at.indices) {
        val x = ink.at[i] % ink.width
        val c = cellAt[x]
        if (c < 0 || ink.gaps[i]) continue
        if (x > 0 && cellAt[x - 1] != c && inked[ink.at[i] - 1] || x + 1 < ink.width && cellAt[x + 1] != c && inked[ink.at[i] + 1]) continue
        if (best[c] < 0 || ratios[i] > ratios[best[c]]) best[c] = i
    }
    return best.filter { it >= 0 }.minByOrNull { ratios[it] }
}

/** For each column, how many of the pixels that [counts] takes lie above each row. */
private inline fun down(ink: Ink, wide: Int, high: Int, left: Int, top: Int, counts: (Int) -> Boolean): IntArray {
    val out = IntArray(wide * (high + 1))
    for (i in ink.at.indices) if (counts(i)) out[(ink.at[i] / ink.width - top + 1) * wide + ink.at[i] % ink.width - left] = 1
    for (r in 1..high) for (c in 0 until wide) out[r * wide + c] += out[(r - 1) * wide + c]
    return out
}

/** Whether [other] draws the same words as this run, or a part of them, at the same place: an outline, a shadow made by hand. */
private fun Run.isDrawnAround(other: Run): Boolean {
    if (other.problem in WHERE_UNKNOWN || abs(other.start.y - start.y) > em / 4) return false
    if (min(box.right, other.box.right) - max(box.left, other.box.left) < min(box.width(), other.box.width()) / 2) return false
    return bare(text).let { mine -> bare(other.text).let { it in mine || mine in it } }
}

/** The lightest and the darkest colour of what was added in each square of [cell] pixels of [area]. */
private class Around(private val area: Rect, private val cell: Int) {
    private val wide = area.width() / cell + 1
    private val lightest = arrayOfNulls<Int>(wide * (area.height() / cell + 1))
    private val darkest = lightest.copyOf()

    fun add(x: Int, y: Int, colour: Int) {
        val c = (y - area.top) / cell * wide + (x - area.left) / cell
        if (lightest[c].let { it == null || luminance(colour) > luminance(it) }) lightest[c] = colour
        if (darkest[c].let { it == null || luminance(colour) < luminance(it) }) darkest[c] = colour
    }

    /** The colour that has the most contrast with [letter] in the square of this pixel and those that touch it: up to a quarter of an em away. */
    fun near(x: Int, y: Int, letter: Int): Int? {
        val cx = (x - area.left) / cell
        val cy = (y - area.top) / cell
        var best: Int? = null
        for (r in max(0, cy - 1)..min(lightest.size / wide - 1, cy + 1)) for (c in max(0, cx - 1)..min(wide - 1, cx + 1)) for (all in arrayOf(lightest, darkest)) {
            val colour = all[r * wide + c] ?: continue
            if (best == null || contrast(colour, letter) > contrast(best, letter)) best = colour
        }
        return best
    }
}

/** What one run of text gave: a measured text, or why there is none ([problem]). [changed]: the pixels it changes. */
private class Found(val run: Run, val window: Int, val owner: Owner, val elementName: TextName?, val inactive: Boolean, val size: Double, val weight: Int?, val thin: Int) {
    var ink: Ink? = null
    var changed = IntArray(0)
    var problem: NotMeasured? = run.problem
    var emoji = false
    var dimmed = false
    var gone = false // nothing of it can be seen

    val place = "${cutText(owner.element?.name ?: "text")} at ${run.box.left.roundToInt()},${run.box.top.roundToInt()} (${run.box.width().roundToInt()}x${run.box.height().roundToInt()} px)"
    fun unmeasured(why: NotMeasured) = UnmeasuredText(cutText(run.text), place, window, why.id, WORDS.getValue(why))
    fun measured(): MeasuredText {
        val patch = weakestPatch(checkNotNull(ink), run.em, run.xHeight, thin, run.cells)
        return MeasuredText(
            cutText(run.text), place, window, inactive, size, bold = weight != null && weight >= 700, weightKnown = weight != null,
            foreground = hex(patch.foreground), background = hex(patch.background), ratio = patch.ratio, elementName = elementName,
            outlinedRatio = if (checkNotNull(ink).beside == null) null else weakestPatch(checkNotNull(ink), run.em, run.xHeight, thin, run.cells, outlined = true).ratio.takeIf { it > patch.ratio },
        )
    }
}

private val WORDS = mapOf(
    NotMeasured.EMOJI to "an emoji has colours of its own and is not judged",
    NotMeasured.COLOUR_FILTER to "a colour filter of its layer or its paint changes the text's colour",
    NotMeasured.SHADOW to "the text has a shadow, which can add to its contrast or take from it",
    NotMeasured.ROTATED to "the text is turned or skewed",
    NotMeasured.PATH to "the text is drawn along a path",
    NotMeasured.GLYPHS to "text is drawn as single glyphs, without its words",
    NotMeasured.RECORDING to "a recorded picture (android.graphics.Picture) is drawn, and text in it can't be seen",
    NotMeasured.OWN_LAYER to "a View is drawn through a layer of its own (setLayerType), and text in it can't be seen",
    NotMeasured.UNSEEN to "the element says this text, and no drawing of it was seen",
    NotMeasured.OWNER to "it can't be told which element the text belongs to, and so whether it is inactive: more than one could be its own, or a disabled one lies there that does not say it",
    NotMeasured.NO_INK to "its letters are too thin for their colour to be read",
    NotMeasured.NO_BACKGROUND to "nothing opaque is drawn behind the text",
    NotMeasured.DRAWN_DIFFERENTLY to "the capture shows this text otherwise than the measurement drew it (a blur or another effect of its layer)",
)

/** An element that says a text, and the runs of it that were drawn; [whole]: they are all of it that shows. */
private class Said(val text: String, val whole: Boolean, val runs: List<Found>)

/** The drawing is larger than the kit measures. */
private class TooLarge(message: String) : Exception(message)

/** The measurement, before it is compared with the capture: that a text's pixels look the same there. */
internal class DrawnText private constructor(
    private val found: List<Found>, private val others: List<UnmeasuredText>, private val said: List<Said>, private val stray: Int,
    private val finished: Bitmap?, private val preview: Rect, private val problem: String?,
) {
    val contrast: TextContrast get() = result(problem)

    private fun result(problem: String?): TextContrast {
        if (problem != null) return TextContrast(emptyList(), emptyList(), 0, emptyList(), 0, problem.take(MAX_PROBLEM))
        val shown = found.filter { !it.gone && !it.dimmed }
        val measured = shown.filter { it.problem == null && it.ink != null }
        val whole = said.groupBy { it.text }.map { (text, all) ->
            ElementText(cutText(text), all.size, all.count { s -> s.runs.isNotEmpty() && s.whole && s.runs.all { it in measured && !it.inactive && !it.emoji } })
        }
        val not = shown.mapNotNull { f -> f.problem?.let(f::unmeasured) } + shown.filter { it.emoji }.map { it.unmeasured(NotMeasured.EMOJI) } + others
        if (max(whole.size, not.size) > MAX_RUNS) return tooLarge("more than $MAX_RUNS texts, or gaps in their measurement, are in the unit")
        return TextContrast(
            measured.map { it.measured() }, not,
            stray, whole, found.count { it.dimmed && !it.gone }, null,
        )
    }

    /** The result, without the texts that [capture] shows otherwise than they were drawn here: a blur, for one, is an effect the software drawing leaves out. */
    fun against(capture: File?): TextContrast {
        val drawn = finished ?: return contrast
        val shot = capture?.let { BitmapFactory.decodeFile(it.path) } ?: return result("there is no capture to compare the measurement with")
        val (dx, dy) = when {
            shot.width == drawn.width && shot.height == drawn.height -> 0 to 0
            shot.width == preview.width() && shot.height == preview.height() -> preview.left to preview.top
            else -> return result("the capture is ${shot.width}x${shot.height}, the screen ${drawn.width}x${drawn.height}, so the two can't be compared")
        }
        for (f in found) {
            val ink = f.ink
            if (f.problem != null || ink == null || f.gone || f.dimmed) continue
            fun isShown(at: Int) = at % drawn.width - dx in 0 until shot.width && at / drawn.width - dy in 0 until shot.height
            if (ink.at.indices.none { !ink.gaps[it] && isShown(ink.at[it]) }) {
                f.gone = true // the picture shows nothing of it
                continue
            }
            val there = f.changed.only(::isShown)
            val a = Rows(drawn)
            val b = Rows(shot)
            if (there.count { far(a[it % drawn.width, it / drawn.width], b[it % drawn.width - dx, it / drawn.width - dy]) } > there.size / 4) f.problem = NotMeasured.DRAWN_DIFFERENTLY
        }
        shot.recycle()
        return contrast
    }

    /** Gives the memory of the drawing back, which is outside the Java heap; nothing can be compared after it. */
    fun release() {
        finished?.recycle()
    }

    private fun far(a: Int, b: Int) = max(abs(Color.red(a) - Color.red(b)), max(abs(Color.green(a) - Color.green(b)), abs(Color.blue(a) - Color.blue(b)))) > 64

    internal companion object {
        /** The largest screen that is measured, and the most that all windows with text come to: eight such tablets of 3520 x 2200. */
        const val MAX_PIXELS = 16_000_000L
        const val MAX_WORK = 64_000_000L

        /** The longest account of a failure that is written, as the adapter's schema has it. */
        const val MAX_PROBLEM = 2_000

        private fun tooLarge(why: String) = TextContrast(emptyList(), listOf(UnmeasuredText("", "none", 1, NotMeasured.TOO_LARGE.id, why)), 0)

        /** The most runs of text a unit can have, and the most entries of each list of its result. The adapter's schema takes no more (`render-results.ts`). */
        const val MAX_RUNS = 2_000

        /** Measures the text of [windows], in the order they are drawn; [preview] is the preview's own view. Never throws. */
        fun of(windows: List<View>, preview: View, maxPixels: Long = MAX_PIXELS): DrawnText = try {
            Measuring(windows, preview, maxPixels).run()
        } catch (e: TooLarge) {
            DrawnText(emptyList(), tooLarge(e.message!!).notVerified, emptyList(), 0, null, Rect(), null)
        } catch (e: Exception) {
            DrawnText(emptyList(), emptyList(), emptyList(), 0, null, Rect(), "the text could not be drawn again: ${describe(e)}")
        }
    }

    /** A bitmap's pixels, read a row at a time. */
    private class Rows(private val bitmap: Bitmap) {
        private val row = IntArray(bitmap.width)
        private var at = -1
        operator fun get(x: Int, y: Int): Int {
            if (y != at) bitmap.getPixels(row, 0, bitmap.width, 0, y, bitmap.width, 1)
            at = y
            return row[x]
        }
    }

    private class Measuring(private val windows: List<View>, private val preview: View, private val maxPixels: Long) {
        private val width = max(1, windows.first().width)
        private val height = max(1, windows.first().height)
        private val names = ElementNames(windows)
        private val found = mutableListOf<Found>()
        private val others = mutableListOf<UnmeasuredText>()
        private val said = mutableListOf<Said>()
        private var stray = 0
        private var work = 0L

        // The drawings, each used again for every window: at most these three and the two of a window's region live at a time.
        private var picture = blank(width, height)
        private var under = blank(width, height)
        private val without by lazy(LazyThreadSafetyMode.NONE) { blank(width, height) }

        private fun blank(w: Int, h: Int): Bitmap {
            if (w.toLong() * h > maxPixels) throw TooLarge("the screen is ${w}x$h pixels, and at most $maxPixels are measured")
            return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        }

        fun run(): DrawnText {
            placesOf(windows).forEachIndexed { index, place ->
                val params = windows[index].layoutParams as? WindowManager.LayoutParams
                val dims = index > 0 && params != null && (params.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND) != 0 && params.dimAmount > 0f
                val inert = params != null && params.takesTheTouchesOf(Rect(0, 0, width, height), place)
                if (dims) {
                    val dim = Color.argb((params!!.dimAmount * 255).toInt(), 0, 0, 0)
                    Canvas(picture).drawColor(dim)
                    if (inert) found.forEach { it.dimmed = true } else found.forEach { f -> f.ink?.veil { dim } }
                }
                if (found.any { !it.gone }) putOver(windows[index], place, inert)
                window(index, place)
            }
            under.recycle()
            if (found.isNotEmpty() || others.isNotEmpty()) without.recycle()
            val hidden = found.filter { it.owner.hidden && !it.gone && it.elementName != null }.groupingBy { it.elementName!!.name }.eachCount()
            val named = found.map { f -> hidden[f.elementName?.name]?.let { n -> f.named(f.elementName!!.copy(texts = f.elementName.texts + n)) } ?: f }
            val now = found.zip(named).toMap()
            val at = IntArray(2).also { preview.getLocationInWindow(it) }
            return DrawnText(named, others, said.map { s -> Said(s.text, s.whole, s.runs.map(now::getValue)) }, stray, picture, Rect(at[0], at[1], at[0] + preview.width, at[1] + preview.height), null)
        }

        private fun Found.named(name: TextName) = Found(run, window, owner, name, inactive, size, weight, thin).also { it.ink = ink; it.changed = changed; it.problem = problem; it.emoji = emoji; it.dimmed = dimmed; it.gone = gone }

        /** Draws a window at its [place] over what is under it, on a [bitmap] that shows the screen from [left], [top] on. */
        private fun draw(root: View, place: Rect, bitmap: Bitmap, left: Int, top: Int, textAs: TextAs, over: Bitmap?, ids: Canvas? = null): TextCanvas {
            bitmap.eraseColor(Color.TRANSPARENT)
            if (over != null) Canvas(bitmap).drawBitmap(over, -left.toFloat(), -top.toFloat(), null)
            val canvas = TextCanvas(bitmap, textAs, ids)
            canvas.translate((place.left - left).toFloat(), (place.top - top).toFloat())
            root.draw(canvas)
            return canvas
        }

        private fun window(index: Int, place: Rect) {
            val root = windows[index]
            under = picture.also { picture = under }
            val runs = draw(root, place, picture, 0, 0, TextAs.ITSELF, under).runs
            val elements = elementsOf(root)
            for (e in elements) if (e.view != null && e.view.layerType != View.LAYER_TYPE_NONE && e.view.isShown && !e.box.isEmpty) {
                others += UnmeasuredText("", "${cutText(e.view.javaClass.simpleName)} at ${e.box.left.roundToInt()},${e.box.top.roundToInt()}", index + 1, NotMeasured.OWN_LAYER.id, WORDS.getValue(NotMeasured.OWN_LAYER))
            }
            if (found.size + runs.size > MAX_RUNS) throw TooLarge("more than $MAX_RUNS pieces of text are drawn")
            val here = runs.map { found(it, index, place, elements) }
            if (here.any { it.problem == null || it.problem !in WHERE_UNKNOWN }) {
                work += width.toLong() * height
                if (work > MAX_WORK * maxPixels / MAX_PIXELS) throw TooLarge("the windows with text come to $work pixels")
                measure(root, place, here)
            }
            found += here
            for (e in elements) {
                val text = e.text ?: continue
                val own = here.filter { it.owner.element === e }
                said += Said(text, e.isAllIn(own.map { it.run to it.owner.from }), own)
                if (e.laid != null && own.isEmpty() && here.none { it.owner.element == null && e.box.contains(it.run.start.x - place.left, it.run.start.y - place.top) } && showsSomething(e, place)) {
                    others += UnmeasuredText(cutText(text), "${cutText(e.name)} at ${e.box.left.roundToInt()},${e.box.top.roundToInt()}", index + 1, NotMeasured.UNSEEN.id, WORDS.getValue(NotMeasured.UNSEEN))
                }
            }
        }

        /** Whether anything but one flat colour is drawn where the element [e] is seen. */
        private fun showsSomething(e: Element, place: Rect): Boolean {
            val r = Rect(e.seen.left.toInt(), e.seen.top.toInt(), e.seen.right.toInt(), e.seen.bottom.toInt()).apply { offset(place.left, place.top) }
            if (!r.intersect(0, 0, width, height) || r.isEmpty) return false
            val rows = Rows(picture)
            val first = rows[r.left, r.top]
            return (r.top until r.bottom).any { y -> (r.left until r.right).any { x -> rows[x, y] != first } }
        }

        private fun found(run: Run, index: Int, place: Rect, elements: List<Element>): Found {
            val root = windows[index]
            val owner = if (run.problem in WHERE_UNKNOWN) Owner(null, null) else elements.ownerOf(run, place.left.toFloat(), place.top.toFloat()) { a, b -> nameOf(a, false) == nameOf(b, false) }
            val letters = run.text.indices.filter { !run.text[it].isWhitespace() }
            // of each place in a layout that could be the run's: what its letters have there, null when that is not known
            fun <T : Comparable<T>> least(of: LaidText.(Int) -> T?): List<T?> = owner.places.map { (e, from) -> letters.map { i -> e.laid?.of(from + i) }.let { all -> if (null in all) null else all.filterNotNull().minOrNull() } }
            val metrics = root.resources.displayMetrics
            return Found(
                run, index + 1, owner, owner.element?.let { nameOf(it, owner.hidden) }, owner.element?.inactive == true,
                declaredSp(run, metrics, root.resources.configuration.fontScale, least { sp(it, run.textSize) }.let { all -> if (null in all) null else all.filterNotNull().minOrNull() }),
                least { weight(it) }.distinct().singleOrNull(),
                ceil(metrics.density).toInt() + 1,
            ).also { if (it.problem == null && owner.unsure) it.problem = NotMeasured.OWNER }
        }

        private fun nameOf(e: Element, hidden: Boolean): TextName? = when {
            e.node != null -> if (hidden) names.ofHiddenText(e.node) else names.ofText(e.node)
            else -> (e.view as? TextView)?.let(names::ofText)
        }

        /** Reads the ink, the colours and the background of the runs [here] of the window [root]. */
        private fun measure(root: View, place: Rect, here: List<Found>) {
            draw(root, place, without, 0, 0, TextAs.NOTHING, under).check(here)
            val margins = here.map { f -> Rect((f.run.box.left - f.run.em / 4).toInt(), (f.run.box.top - f.run.em / 4).toInt(), (f.run.box.right + f.run.em / 4).toInt() + 1, (f.run.box.bottom + f.run.em / 4).toInt() + 1).takeIf { it.intersect(0, 0, width, height) } ?: Rect() }
            countStray(margins)
            val region = Rect()
            here.forEachIndexed { i, f -> if (f.problem !in WHERE_UNKNOWN || f.problem == null) region.union(margins[i]) }
            if (region.isEmpty) return here.forEach { if (it.problem == null || it.problem !in WHERE_UNKNOWN) it.gone = true }
            val w = region.width()
            val h = region.height()
            val one = blank(w, h)
            val two = blank(w, h)
            try {
                read(root, place, here, margins, region, one, two)
            } finally {
                one.recycle()
                two.recycle()
            }
        }

        private fun read(root: View, place: Rect, here: List<Found>, margins: List<Rect>, region: Rect, one: Bitmap, two: Bitmap) {
            val w = region.width()
            val h = region.height()
            draw(root, place, one, region.left, region.top, TextAs.BLACK, under).check(here)
            draw(root, place, two, region.left, region.top, TextAs.WHITE, under).check(here)
            val visible = BitSet(w * h)
            val ownColours = BitSet() // what is neither black nor white is an emoji's
            val black = Rows(one)
            val white = Rows(two)
            val behind = Rows(without)
            val drawn = Rows(picture)
            for (y in 0 until h) for (x in 0 until w) {
                if (black[x, y] != white[x, y]) visible.set(y * w + x) else if (black[x, y] != behind[x + region.left, y + region.top]) ownColours.set(y * w + x)
            }
            two.eraseColor(Color.TRANSPARENT)
            draw(root, place, one, region.left, region.top, TextAs.LETTERS, under, Canvas(two)).check(here)
            val letters = Rows(one)
            val ids = Rows(two)
            here.forEachIndexed { i, f ->
                if (f.problem != null && f.problem in WHERE_UNKNOWN) return@forEachIndexed
                val r = margins[i]
                val own = (0xFF shl 24) or (i + 1)
                val at = Ints()
                val inks = Ints()
                val backs = Ints()
                val changed = Ints()
                var bare = false
                for (y in r.top until r.bottom) for (x in r.left until r.right) {
                    val rx = x - region.left
                    val ry = y - region.top
                    val id = ids[rx, ry]
                    if (id != 0 && id != own) continue
                    if (drawn[x, y] != behind[x, y]) changed += y * width + x
                    if (id != own || !visible[ry * w + rx]) continue
                    at += y * width + x
                    inks += letters[rx, ry]
                    backs += behind[x, y]
                    if (Color.alpha(behind[x, y]) != 255) bare = true
                }
                f.changed = changed.toIntArray()
                f.emoji = f.problem == null && mayHoldEmoji(f.run.text) && f.run.box.let { b ->
                    (max(r.top, b.top.toInt()) until min(r.bottom, b.bottom.toInt() + 1)).any { y -> (max(r.left, b.left.toInt()) until min(r.right, b.right.toInt() + 1)).any { x -> ownColours[(y - region.top) * w + x - region.left] } }
                }
                when {
                    // a shadowed or turned text that changes no pixel is not visible; the others may be there unseen by this comparison
                    f.problem == NotMeasured.SHADOW || f.problem == NotMeasured.ROTATED -> f.gone = changed.size == 0
                    f.problem == NotMeasured.COLOUR_FILTER -> Unit
                    at.size == 0 -> if (f.emoji) Unit else if (isOwnChange(f, ids, region)) f.problem = NotMeasured.NO_INK else f.gone = true
                    bare && f.problem == null -> f.problem = NotMeasured.NO_BACKGROUND
                    else -> f.ink = withGaps(at, inks, backs, behind, copiesAround(i, here, r, region, ids, letters))
                }
            }
        }

        /** The letters of the copies of run [i]'s words that are drawn around it, or `null` when there is none. */
        private fun copiesAround(i: Int, here: List<Found>, r: Rect, region: Rect, ids: Rows, letters: Rows): Around? {
            val copies = BitSet().also { all -> here.forEachIndexed { j, other -> if (j != i && here[i].run.isDrawnAround(other.run)) all.set(j + 1) } }
            if (copies.isEmpty) return null
            val around = Around(r, max(1, ceil(here[i].run.em / 8).toInt()))
            for (y in r.top until r.bottom) for (x in r.left until r.right) {
                val id = ids[x - region.left, y - region.top]
                if (id != 0 && copies[id and 0xFFFFFF]) around.add(x, y, letters[x - region.left, y - region.top])
            }
            return around
        }

        /** The ink, and the pixels of the columns between its letters that hold none. */
        private fun withGaps(at: Ints, letters: Ints, backs: Ints, behind: Rows, copies: Around?): Ink {
            val colourAt = HashMap<Int, Int>() // of each column with ink, one of its letters' colours
            for (i in 0 until at.size) colourAt.putIfAbsent(at[i] % width, letters[i])
            val columns = colourAt.keys.sorted()
            val inked = at.size
            for (y in at[0] / width..at[inked - 1] / width) for ((a, b) in columns.zipWithNext()) for (x in a + 1 until b) {
                at += y * width + x
                letters += colourAt.getValue(if (x - a < b - x) a else b)
                backs += behind[x, y]
            }
            val beside = copies?.let { c -> IntArray(at.size) { i -> if (i < inked) c.near(at[i] % width, at[i] / width, letters[i]) ?: backs[i] else backs[i] } }
            return Ink(width, at.toIntArray(), letters.toIntArray(), backs.toIntArray(), BitSet().also { it.set(inked, at.size) }, beside)
        }

        /** Whether [f], of which no letter was found, still changes a pixel in its box that is not at another run's edge. */
        private fun isOwnChange(f: Found, ids: Rows, region: Rect): Boolean = f.changed.any { at ->
            val x = at % width
            val y = at / width
            f.run.box.contains(x + 0.5f, y + 0.5f) && (-1..1).all { dy -> (-1..1).all { dx ->
                val rx = x + dx - region.left
                val ry = y + dy - region.top
                rx !in 0 until region.width() || ry !in 0 until region.height() || ids[rx, ry] == 0
            } }
        }

        /** Every drawing of a window has the same runs in the same order, or nothing that is read from them can be relied on. */
        private fun TextCanvas.check(here: List<Found>) = check(runs.size == here.size) { "${here.size} runs of text were drawn, and then ${runs.size}" }

        private fun countStray(known: List<Rect>) {
            val drawn = Rows(picture)
            val behind = Rows(without)
            val own = BitSet(width)
            for (y in 0 until height) {
                own.clear()
                for (r in known) if (y >= r.top && y < r.bottom) own.set(r.left, r.right)
                for (x in 0 until width) if (drawn[x, y] != behind[x, y] && !own[x]) stray++
            }
        }

        /**
         * Puts a window over the texts found below it: what it covers of them is gone, and what shows through it has the colours
         * it leaves. [inert]: it takes the touches of the screen, so that an even veil of it is a scrim.
         */
        private fun putOver(root: View, place: Rect, inert: Boolean) {
            without.eraseColor(Color.TRANSPARENT)
            Canvas(without).let { it.translate(place.left.toFloat(), place.top.toFloat()); root.draw(it) }
            val layer = Rows(without)
            val everywhere = inert && (0 until height).all { y -> (0 until width).all { x -> Color.alpha(layer[x, y]) != 0 } }
            fun cover(at: Int) = layer[at % width, at / width]
            for (f in found) {
                if (f.gone) continue
                val before = f.changed.size
                f.changed = f.changed.only { Color.alpha(cover(it)) != 255 }
                val ink = f.ink
                if (ink == null) {
                    if (before > 0 && f.changed.isEmpty()) f.gone = true
                    if (!f.gone && everywhere && f.changed.isEven(::cover)) f.dimmed = true
                    continue
                }
                ink.keep { Color.alpha(cover(ink.at[it])) != 255 }
                if (ink.isEmpty) {
                    f.gone = true
                    continue
                }
                if (f.dimmed) continue
                // a window that veils the whole screen, and this text evenly, dims it as the window manager would (a bottom sheet's scrim)
                if (everywhere && ink.at.isEven(::cover)) f.dimmed = true
                ink.veil(::cover)
            }
        }
    }
}

/** The runs whose place is not known: they are left in every drawing. */
private val WHERE_UNKNOWN = setOf<NotMeasured?>(NotMeasured.PATH, NotMeasured.GLYPHS, NotMeasured.RECORDING)

internal fun drawnText(windows: List<View>, preview: View): DrawnText = DrawnText.of(windows, preview)
