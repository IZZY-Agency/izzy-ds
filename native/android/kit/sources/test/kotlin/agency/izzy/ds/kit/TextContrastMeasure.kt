package agency.izzy.ds.kit

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Region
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

/** The part of a window that takes touches, `null` for the whole of it. No API reads back what `setTouchableRegion` was given: where it can't be read, the window is taken for one that takes none. */
private fun touchableRegionOf(root: View): Region? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null // no app can set one
    val surface = root.rootSurfaceControl ?: return null
    return try {
        surface.javaClass.getDeclaredField("mTouchableRegion").apply { isAccessible = true }.get(surface) as Region?
    } catch (_: Exception) {
        Region()
    }
}

/** The drawing is larger than the kit measures. */
private class TooLarge(message: String) : Exception(message)

/** So much of something as there is; [why] says what is refused once it is used up. */
private class Budget(private val most: Long, private val why: String) {
    private var used = 0L

    /** Takes [more] of it, before it is used. */
    fun take(more: Long) {
        used += more
        if (used > most) throw TooLarge(why)
    }
    fun take(more: Int) = take(more.toLong())
    fun give(back: Int) {
        used -= back
    }
}

/** What a unit may take: [kept], in what it holds at a time ([DrawnText.MAX_KEPT]), and [steps], in what is looked at ([DrawnText.MAX_STEPS]). */
private class Room {
    val kept = Budget(DrawnText.MAX_KEPT, "the letters, and the gaps between them, come to more than ${DrawnText.MAX_KEPT} pixels to keep")
    var steps = steps()
        private set

    /** The result is made more than once, and each time takes the same steps. */
    fun again() {
        steps = steps()
    }
    private fun steps() = Budget(DrawnText.MAX_STEPS, "the search for the weakest part of its texts takes more than ${DrawnText.MAX_STEPS} steps")
}

/** Numbers one after the other, without an object for each: a text has tens of thousands of pixels. In pieces, so that growing copies nothing large. */
private class Ints {
    private val pieces = ArrayList<IntArray>()
    var size = 0
        private set
    operator fun plusAssign(n: Int) {
        val piece = size shr 12
        val i = size and 4095
        if (piece == pieces.size) pieces.add(IntArray(64)) else if (i == pieces[piece].size) pieces[piece] = pieces[piece].copyOf(i * 2)
        pieces[piece][i] = n
        size++
    }
    operator fun get(i: Int) = pieces[i shr 12][i and 4095]
    fun grow(i: Int) {
        pieces[i shr 12][i and 4095]++
    }
}
private inline fun IntArray.only(which: (Int) -> Boolean): IntArray {
    val out = IntArray(count { which(it) })
    var n = 0
    for (p in this) if (n < out.size && which(p)) out[n++] = p
    return out
}

/**
 * The gaps of a text, which are no ink: the pixels between two of its letters, in the columns where no letter has any. Kept as
 * ranges of a row, each in one colour of the letters, the nearest one's, and one of the background: a range begins at
 * [from] (y * width + x) and is [long] pixels wide. They go row by row, as the ink does. Each is taken from the [room] before it
 * is made.
 */
private class Gaps(private val room: Room) {
    val from = Ints()
    val long = Ints()
    val letters = Ints()
    val behind = Ints()
    val size get() = from.size

    fun add(at: Int, letter: Int, back: Int) {
        val last = size - 1
        if (last >= 0 && from[last] + long[last] == at && letters[last] == letter && behind[last] == back) return long.grow(last)
        room.kept.take(1)
        from += at
        long += 1
        letters += letter
        behind += back
    }

    /** The gaps that [add] makes of each pixel of these, and of the number of its range; until they are made, both are kept. */
    inline fun made(add: Gaps.(Int, Int) -> Unit): Gaps {
        val new = Gaps(room)
        for (g in 0 until size) {
            room.steps.take(long[g])
            for (at in from[g] until from[g] + long[g]) new.add(at, g)
        }
        room.kept.give(size)
        return new
    }
}

/**
 * The [colours] of an outline, one for each pixel of the letters: that of the nearest pixel beside them, which is [from] there:
 * the copy's, or the background's where the copy does not reach round them. [contacts]: all the pixels of the copy that border
 * the letters.
 */
private class Beside(val from: IntArray, val colours: IntArray, val contacts: Ints)

/**
 * Pixels of a text: [at], as y * [width] + x of the screen, row by row, with the letters' colour and the background there.
 * [beside]: what lies around the letters, where a copy of the same words is drawn around them.
 */
private class Ink(val width: Int, var at: IntArray, var letters: IntArray, var behind: IntArray, var gaps: Gaps, val room: Room) {
    var beside: Beside? = null

    /** What it takes of [DrawnText.MAX_KEPT]. */
    val size get() = at.size + gaps.size + beside.let { if (it == null) 0 else at.size + it.contacts.size }
    val isEmpty get() = at.isEmpty()

    /** Where the pixel [p] stands in [at], negative where it is no ink. */
    fun indexOf(p: Int) = at.binarySearch(p)

    inline fun keep(which: (Int) -> Boolean) {
        val kept = IntArray(at.size) { it }.only { which(at[it]) }
        if (kept.size < at.size) {
            val each = if (beside == null) 1 else 2
            room.kept.take(kept.size * each)
            room.kept.give(at.size * each)
            at = IntArray(kept.size) { at[kept[it]] }
            letters = IntArray(kept.size) { letters[kept[it]] }
            behind = IntArray(kept.size) { behind[kept[it]] }
            beside = beside?.let { all -> Beside(IntArray(kept.size) { all.from[kept[it]] }, IntArray(kept.size) { all.colours[kept[it]] }, all.contacts) }
        }
        gaps = gaps.made { p, g -> if (which(p)) add(p, gaps.letters[g], gaps.behind[g]) }
    }

    /** Puts a colour, that may let some of them through, over each pixel; and over what lies beside the letters the colour there. */
    inline fun veil(of: (Int) -> Int) {
        beside?.let { for (i in it.from.indices) it.colours[i] = blend(of(it.from[i]), it.colours[i]) }
        for (i in at.indices) {
            val c = of(at[i])
            if (Color.alpha(c) == 0) continue
            letters[i] = blend(c, letters[i])
            behind[i] = blend(c, behind[i])
        }
        gaps = gaps.made { p, g -> of(p).let { c -> add(p, blend(c, gaps.letters[g]), blend(c, gaps.behind[g])) } }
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
private fun weakestPatch(ink: Ink, em: Float, xHeight: Float, thin: Int, cells: FloatArray, room: Room, outlined: Boolean = false): Colours {
    val beside = if (outlined) ink.beside?.colours else null
    val gaps = ink.gaps
    val ratios = DoubleArray(ink.at.size) { i -> contrast(ink.letters[i], ink.behind[i]).let { if (beside == null) it else max(it, contrast(ink.letters[i], beside[i])) } }
    val known = Ratios()
    fun gapRatio(g: Int) = known.of(gaps.letters[g], gaps.behind[g])
    fun pair(i: Int) = Colours(ratios[i], ink.letters[i], ink.behind[i])
    val levels = Levels(room.kept).run {
        for (r in ratios) add(r)
        for (g in 0 until gaps.size) add(gapRatio(g))
        sorted()
    }
    if (levels.size == 1) return pair(0)
    var left = ink.at.minOf { it % ink.width }
    var right = ink.at.maxOf { it % ink.width }
    var top = ink.at.first() / ink.width
    var bottom = ink.at.last() / ink.width
    for (g in 0 until gaps.size) {
        left = min(left, gaps.from[g] % ink.width)
        right = max(right, gaps.from[g] % ink.width + gaps.long[g] - 1)
        top = min(top, gaps.from[g] / ink.width)
        bottom = max(bottom, gaps.from[g] / ink.width)
    }
    val wide = right - left + 1
    val high = bottom - top + 1
    val isGap = BooleanArray(wide)
    for (g in 0 until gaps.size) (gaps.from[g] % ink.width - left).let { isGap.fill(true, it, it + gaps.long[g]) }
    val inkOfRow = rowsOf(ink.at.size, high) { ink.at[it] / ink.width - top }
    val gapsOfRow = rowsOf(gaps.size, high) { gaps.from[it] / ink.width - top }
    val hasInk = BooleanArray(wide).also { all -> for (at in ink.at) all[at % ink.width - left] = true }
    val quarter = ceil(em / 4).toInt().coerceAtLeast(1)
    val inked = hasInk.count { it }
    val need = if (inked < quarter) (inked + 1) / 2 else quarter
    val height = max(ceil(xHeight / 4).toInt(), thin + 1)

    /** How much ink the row has from the column [from] up to [until]: its pixels stand in order. */
    fun inkIn(row: Int, from: Int, until: Int): Int {
        fun before(column: Int): Int = ink.at.binarySearch((row + top) * ink.width + column + left, inkOfRow[row], inkOfRow[row + 1]).let { if (it < 0) -it - 1 else it }
        return before(until) - before(from)
    }

    /** Whether some patch has no pixel above [level]. The rows it looks at are counted column by column, and nothing is kept for each pixel. */
    fun weakAt(level: Double): Boolean {
        room.steps.take(3L * (ink.at.size + gaps.size) + wide.toLong() * (max(0, high - height) + 2))
        val filled = IntArray(wide)
        val strong = IntArray(wide)
        // of the gaps, where the count of a column differs from that of the one before it: a range has two ends however wide it is
        val filledStep = IntArray(wide + 1)
        val strongStep = IntArray(wide + 1)
        fun row(r: Int, by: Int) {
            for (i in inkOfRow[r] until inkOfRow[r + 1]) {
                val c = ink.at[i] % ink.width - left
                filled[c] += by
                if (ratios[i] > level) strong[c] += by
            }
            for (g in gapsOfRow[r] until gapsOfRow[r + 1]) {
                val from = gaps.from[g] % ink.width - left
                val above = gapRatio(g) > level
                val until = from + gaps.long[g]
                filledStep[from] += by
                filledStep[until] -= by
                if (above) {
                    strongStep[from] += by
                    strongStep[until] -= by
                }
            }
        }
        fun look(from: Int, until: Int, whole: Boolean): Boolean {
            var start = 0
            var count = 0
            var between = 0
            var gapsFilled = 0
            var gapsStrong = 0
            for (c in 0..wide) {
                gapsFilled += filledStep[c]
                gapsStrong += strongStep[c]
                val isStrong = c < wide && strong[c] + gapsStrong > 0
                if (c < wide && (filled[c] + gapsFilled == 0 || (isGap[c] && isStrong))) continue
                if (c < wide && !isStrong) {
                    if (isGap[c]) between++ else count++
                    continue
                }
                // every row of the patch holds ink of it, half as much as the patch is wide: more than the feet of the letters stand there
                if (count + min(between, need / 2) >= need && !whole) room.steps.take(until - from)
                if (count + min(between, need / 2) >= need && (whole || (from until until).all { r -> inkIn(r, start, c) >= (need + 1) / 2 })) return true
                start = c + 1
                count = 0
                between = 0
            }
            return false
        }
        for (r in 0 until min(height, high)) row(r, 1)
        for (from in 0..high - height) {
            if (look(from, from + height, false)) return true
            row(from, -1)
            if (from + height < high) row(from + height, 1)
        }
        for (counts in arrayOf(filled, strong, filledStep, strongStep)) counts.fill(0)
        for (r in 0 until high) row(r, 1)
        return look(0, high, true)
    }
    var low = 0
    var up = levels.size - 1
    while (low < up) {
        val middle = (low + up) / 2
        if (weakAt(levels[middle])) up = middle else low = middle + 1
    }
    val letter = weakestLetter(ink, ratios, cells)
    if (letter != null && ratios[letter] < levels[low]) return pair(letter)
    val there = ratios.indexOfFirst { it == levels[low] }
    return if (there >= 0) pair(there) else (0 until gaps.size).first { gapRatio(it) == levels[low] }.let { Colours(levels[low], gaps.letters[it], gaps.behind[it]) }
}

/** The contrast of pairs of colours, of which the last few thousand are remembered: a gap has millions of ranges and few pairs. */
private class Ratios {
    private val pairs = LongArray(4096) { -1 }
    private val ratios = DoubleArray(4096)
    fun of(a: Int, b: Int): Double {
        val pair = ((a and 0xFFFFFF).toLong() shl 24) or (b and 0xFFFFFF).toLong()
        val at = ((pair * -0x61c8864680b583ebL) ushr 52).toInt()
        if (pairs[at] != pair) {
            pairs[at] = pair
            ratios[at] = contrast(a, b)
        }
        return ratios[at]
    }
}

/** The different numbers among those added; what they need beyond a few thousand is taken from [kept] until they are [sorted]. */
private class Levels(private val kept: Budget) {
    private var all = DoubleArray(4096)
    private var n = 0
    private var taken = 0
    private var last = Double.NaN

    fun add(x: Double) {
        if (x == last) return
        last = x
        if (n == all.size) {
            compact()
            if (n > all.size / 2) {
                kept.take(all.size * 2)
                taken += all.size * 2
                all = all.copyOf(all.size * 2)
            }
        }
        all[n++] = x
    }
    private fun compact() {
        all.sort(0, n)
        var m = 0
        for (i in 0 until n) if (m == 0 || all[m - 1] != all[i]) all[m++] = all[i]
        n = m
    }

    /** All of them, the least first. */
    fun sorted(): DoubleArray {
        compact()
        kept.give(taken)
        return all.copyOf(n)
    }
}

/** Where each of [high] rows begins among [size] things that stand row by row, and where the last one ends. */
private inline fun rowsOf(size: Int, high: Int, row: (Int) -> Int): IntArray {
    val out = IntArray(high + 1)
    for (i in 0 until size) out[row(i) + 1]++
    for (r in 0 until high) out[r + 1] += out[r]
    return out
}

/**
 * Of the letter whose ink is the weakest as a whole, the pixel with the most contrast: the ratio that no part of it is over.
 * What a neighbour's ink reaches over into a letter's place, at its first or last column, is not the letter's.
 */
private fun weakestLetter(ink: Ink, ratios: DoubleArray, cells: FloatArray): Int? {
    val inked = BitSet()
    for (at in ink.at) inked.set(at)
    val cellAt = IntArray(ink.width) { -1 }
    for (c in 0 until cells.size / 2) for (x in max(0, (cells[2 * c] - 0.5f).roundToInt()) until min(ink.width, (cells[2 * c + 1] - 0.5f).roundToInt())) if (cellAt[x] < 0) cellAt[x] = c
    val best = IntArray(cells.size / 2) { -1 }
    for (i in ink.at.indices) {
        val x = ink.at[i] % ink.width
        val c = cellAt[x]
        if (c < 0) continue
        if (x > 0 && cellAt[x - 1] != c && inked[ink.at[i] - 1] || x + 1 < ink.width && cellAt[x + 1] != c && inked[ink.at[i] + 1]) continue
        if (best[c] < 0 || ratios[i] > ratios[best[c]]) best[c] = i
    }
    return best.filter { it >= 0 }.minByOrNull { ratios[it] }
}

/** What one run of text gave: a measured text, or why there is none ([problem]). [changed]: the pixels it changes. */
private class Found(val run: Run, val window: Int, val owner: Owner, val elementName: TextName?, val inactive: Boolean, val size: Double, val weight: Int?, val thin: Int) {
    var ink: Ink? = null
    var changed = IntArray(0)
    var problem: NotMeasured? = run.problem
    var emoji = false
    var dimmed = false
    var gone = false // nothing of it can be seen
    var part = run.cut // a clip, or the edge of the picture, takes some of its letters
    var drew = 0 // the pixels of its letters as it was drawn, before anything lay over them

    /** Whether every pixel its letters were drawn with is still its own, and seen. */
    val isWhole get() = !part && ink.let { it != null && it.at.size >= drew }

    /** Whether all its places are such: those of its letters, which may have the colour of what is behind them, and what else it changes. */
    inline fun isAll(which: (Int) -> Boolean) = (ink != null || changed.isNotEmpty()) && ink.let { it == null || it.at.all(which) } && changed.all(which)

    val place = "${cutText(owner.element?.name ?: "text")} at ${run.box.left.roundToInt()},${run.box.top.roundToInt()} (${run.box.width().roundToInt()}x${run.box.height().roundToInt()} px)"
    fun unmeasured(why: NotMeasured) = UnmeasuredText(cutText(run.text), place, window, why.id, WORDS.getValue(why))
    fun measured(room: Room): MeasuredText {
        val ink = checkNotNull(ink)
        val patch = weakestPatch(ink, run.em, run.xHeight, thin, run.cells, room)
        val outlined = if (ink.beside == null) null else weakestPatch(ink, run.em, run.xHeight, thin, run.cells, room, outlined = true).ratio
        return MeasuredText(
            cutText(run.text), place, window, inactive, size, bold = weight != null && weight >= 700, weightKnown = weight != null,
            foreground = hex(patch.foreground), background = hex(patch.background), ratio = patch.ratio, elementName = elementName,
            outlinedRatio = outlined?.takeIf { it > patch.ratio },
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
    NotMeasured.MASKED to "a shader clips the text, which can leave a part of each pixel of it",
    NotMeasured.LAYERED to "another text shares pixels with it through a layer, a mask or a colour that lets one of them through, so it can't be told what people see of each",
    NotMeasured.OUTLINE_COVERED to "a window above lies over a part of the outline that a copy of its words gives it, so it can't be told what is left of it",
    NotMeasured.OUTLINE_THIN to "a copy of its words is drawn at its place as an outline, too thin for its pixels to be told from those of the letters",
    NotMeasured.NO_BACKGROUND to "nothing opaque is drawn behind the text",
    NotMeasured.DRAWN_DIFFERENTLY to "the capture shows this text otherwise than the measurement drew it (a blur or another effect of its layer)",
)

/** An element that says a text, and the runs of it that were drawn; [whole]: they are all of it. */
private class Said(val text: String, val whole: Boolean, val runs: List<Found>)

/** The measurement, before it is compared with the capture: that a text's pixels look the same there. */
internal class DrawnText private constructor(
    private val found: List<Found>, private val others: List<UnmeasuredText>, private val said: List<Said>, private val stray: Int,
    private val finished: Bitmap?, private val preview: Rect, private val problem: String?, private val room: Room = Room(),
) {
    val contrast: TextContrast get() = result(problem)

    private fun result(problem: String?): TextContrast = try {
        room.again()
        made(problem)
    } catch (e: TooLarge) {
        tooLarge(e.message!!)
    }

    private fun made(problem: String?): TextContrast {
        if (problem != null) return TextContrast(emptyList(), emptyList(), 0, emptyList(), 0, problem.take(MAX_PROBLEM))
        val shown = found.filter { !it.gone && !it.dimmed }
        val measured = shown.filter { it.problem == null && it.ink != null }
        val texts = measured.associateWith { it.measured(room) }
        val whole = said.groupBy { it.text }.map { (text, all) ->
            ElementText(
                cutText(text), all.size, all.count { s -> s.runs.isNotEmpty() && s.whole && s.runs.all { it in texts && it.isWhole && !it.inactive && !it.emoji } }, digestOfCut(text),
                outlined = all.flatMap { it.runs }.mapNotNull(texts::get).filter { it.outlinedRatio != null }.minOfOrNull { it.ratio },
            )
        }
        val not = shown.mapNotNull { f -> f.problem?.let(f::unmeasured) } + shown.filter { it.emoji }.map { it.unmeasured(NotMeasured.EMOJI) } + others
        if (max(whole.size, not.size) > MAX_RUNS) return tooLarge("more than $MAX_RUNS texts, or gaps in their measurement, are in the unit")
        return TextContrast(
            texts.values.toList(), not,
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
            if (ink.at.none(::isShown)) {
                f.gone = true // the picture shows nothing of it
                continue
            }
            if (!ink.at.all(::isShown)) f.part = true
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
        /** The largest screen that is measured: a tablet of 3520 x 2200 has half of it. */
        const val MAX_PIXELS = 16_000_000L

        /**
         * The most pixels that are drawn, in all the drawings of all the windows, each counted before it is made: a window with text
         * takes about 13 times the screen and one without 5 times. So there is room for four windows with text on the largest screen, for
         * nine on such a tablet and for some 30 on a phone.
         */
        const val MAX_WORK = 1_000_000_000L

        /**
         * The most that is kept of all texts at a time: each pixel of a letter counts twice, as its ink and as what it changes, and
         * each range of a gap once ([Gaps]); while they are made anew, old and new; and so do the different ratios of a text while it is
         * searched, two for each. That is 8 to 16 bytes each, and a test's heap may have 256 MB.
         */
        const val MAX_KEPT = 6_000_000L

        /** The most pixels that are looked at, in all the texts: about ten seconds. A text is searched a few times over its area, and texts can lie over each other. */
        const val MAX_STEPS = 1_000_000_000L

        /** The most runs of a window that are drawn alone to see what each shows; of more, that meet others through a layer, none is measured. Those that can't show ([Run.clear]) are none of them. */
        const val MAX_MIXED = 24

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

    /** A bitmap's pixels, read a row at a time; the last four are kept, for what looks at the rows beside one. */
    private class Rows(private val bitmap: Bitmap) {
        private val rows = Array(4) { IntArray(bitmap.width) }
        private val at = IntArray(4) { -1 }
        operator fun get(x: Int, y: Int): Int {
            val row = rows[y and 3]
            if (y != at[y and 3]) bitmap.getPixels(row, 0, bitmap.width, 0, y, bitmap.width, 1)
            at[y and 3] = y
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
        private val work = Budget(DrawnText.MAX_WORK * maxPixels / DrawnText.MAX_PIXELS, "drawing its windows again takes more than ${DrawnText.MAX_WORK * maxPixels / DrawnText.MAX_PIXELS} pixels")
        private val room = Room()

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
                val region = touchableRegionOf(windows[index])
                val inert = found.map { f -> index > 0 && params != null && f.isAll { params.takesInputAt(it % width, it / width, place, region) } }
                // as the picture has it: a dim that rounds to nothing paints nothing, and leaves nothing out
                val shade = if (index == 0 || params == null || (params.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND) == 0) 0 else (params.dimAmount * 255).toInt().coerceIn(0, 255)
                if (shade > 0) {
                    work.take(width.toLong() * height)
                    val dim = Color.argb(shade, 0, 0, 0)
                    Canvas(picture).drawColor(dim)
                    found.forEachIndexed { i, f -> if (inert[i]) f.dimmed = true else f.ink?.veil { dim } }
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
            return DrawnText(named, others, said.map { s -> Said(s.text, s.whole, s.runs.map(now::getValue)) }, stray, picture, Rect(at[0], at[1], at[0] + preview.width, at[1] + preview.height), null, room)
        }

        private fun Found.named(name: TextName) = Found(run, window, owner, name, inactive, size, weight, thin).also { it.ink = ink; it.changed = changed; it.problem = problem; it.emoji = emoji; it.dimmed = dimmed; it.gone = gone; it.part = part; it.drew = drew }

        /** Draws a window at its [place] over what is under it, on a [bitmap] that shows the screen from [left], [top] on. */
        private fun draw(root: View, place: Rect, bitmap: Bitmap, left: Int, top: Int, textAs: TextAs, over: Bitmap?, ids: Canvas? = null, only: Int? = null, marked: (Int) -> Unit = {}): TextCanvas {
            work.take((if (over == null) 1L else 2L) * bitmap.width * bitmap.height)
            bitmap.eraseColor(Color.TRANSPARENT)
            if (over != null) Canvas(bitmap).drawBitmap(over, -left.toFloat(), -top.toFloat(), null)
            val canvas = TextCanvas(bitmap, textAs, ids, only, marked)
            canvas.drawWindow(root, place.left - left, place.top - top)
            return canvas
        }

        /** Draws the window [root] with the alpha its own params give all of it, which the system applies to its surface. */
        private fun Canvas.drawWindow(root: View, left: Int, top: Int) {
            val alpha = ((root.layoutParams as? WindowManager.LayoutParams)?.alpha ?: 1f).coerceIn(0f, 1f)
            if (alpha < 1f) saveLayer(null, Paint().also { it.alpha = (alpha * 255).roundToInt() }) else save()
            translate(left.toFloat(), top.toFloat())
            root.draw(this)
            restore()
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
            val shown = shownOfThoseThatMix(root, place, here, region, one, two)
            two.eraseColor(Color.TRANSPARENT)
            room.steps.take(margins.sumOf { it.width().toLong() * it.height() }) // here, as nothing may be thrown while a view draws itself
            val row = IntArray(w)
            draw(root, place, one, region.left, region.top, TextAs.LETTERS, under, Canvas(two)) { i ->
                val r = margins[i]
                for (y in r.top until r.bottom) {
                    two.getPixels(row, 0, w, r.left - region.left, y - region.top, r.width(), 1)
                    for (x in 0 until r.width()) if (row[x] and 0xFFFFFF == i + 1) here[i].drew++
                }
            }.check(here)
            val letters = Rows(one)
            val marks = Rows(two)
            /** The number of the run, its index + 1, whose letter has this pixel, though something may lie over it; 0 for none. */
            fun owner(x: Int, y: Int): Int {
                for ((i, pixels) in shown) if (pixels[y * w + x]) return i + 1
                return (marks[x, y] and 0xFFFFFF).let { if (it - 1 in shown) 0 else it }
            }
            here.forEachIndexed { i, f ->
                if (f.problem != null && f.problem in WHERE_UNKNOWN) return@forEachIndexed
                val r = margins[i]
                fun isInk(x: Int, y: Int) = owner(x - region.left, y - region.top) == i + 1 && visible[(y - region.top) * w + x - region.left]
                fun isChanged(x: Int, y: Int) = drawn[x, y] != behind[x, y] && (owner(x - region.left, y - region.top).let { it == 0 || it == i + 1 } || shown[i]?.get((y - region.top) * w + x - region.left) == true)
                room.steps.take(2L * r.width() * r.height() * (1 + shown.size))
                var inked = 0
                var changes = 0
                for (y in r.top until r.bottom) for (x in r.left until r.right) {
                    if (isInk(x, y)) inked++
                    if (isChanged(x, y)) changes++
                }
                room.kept.take(inked + changes)
                val at = IntArray(inked)
                val inks = IntArray(inked)
                val backs = IntArray(inked)
                val changed = IntArray(changes)
                var bare = false
                inked = 0
                changes = 0
                for (y in r.top until r.bottom) for (x in r.left until r.right) {
                    if (isChanged(x, y)) changed[changes++] = y * width + x
                    if (!isInk(x, y)) continue
                    at[inked] = y * width + x
                    inks[inked] = letters[x - region.left, y - region.top]
                    backs[inked++] = behind[x, y]
                    if (Color.alpha(behind[x, y]) != 255) bare = true
                }
                f.changed = changed
                f.emoji = f.problem == null && mayHoldEmoji(f.run.text) && f.run.box.let { b ->
                    (max(r.top, b.top.toInt()) until min(r.bottom, b.bottom.toInt() + 1)).any { y -> (max(r.left, b.left.toInt()) until min(r.right, b.right.toInt() + 1)).any { x -> ownColours[(y - region.top) * w + x - region.left] } }
                }
                when {
                    // a shadowed or turned text that changes no pixel is not visible; the others may be there unseen by this comparison
                    f.problem == NotMeasured.SHADOW || f.problem == NotMeasured.ROTATED -> f.gone = changed.size == 0
                    f.problem == NotMeasured.MASKED -> f.gone = r.isEmpty || f.run.clear // off the screen, or in a layer nobody sees
                    f.problem == NotMeasured.COLOUR_FILTER || f.problem == NotMeasured.LAYERED -> Unit
                    at.size == 0 -> if (f.emoji) Unit else if (isOwnChange(f, region, ::owner)) f.problem = NotMeasured.NO_INK else f.gone = true
                    bare && f.problem == null -> f.problem = NotMeasured.NO_BACKGROUND
                    else -> f.ink = withGaps(at, inks, backs, behind)
                }
                if (f.ink == null) room.kept.give(at.size)
            }
            outlines(here, region, letters, shown.size, ::owner)
        }

        /**
         * Of each run whose letters meet another's through a layer, a mask or a translucent colour ([Run.mixesWith]), the pixels of
         * the region that it alone changes: drawn once in black and once in white among the others as they are. The order they are
         * drawn in says nothing there: a copy in a layer that is wiped has none. Where two of them show in one pixel, it can't be told whose colours
         * people see, and neither is measured.
         */
        private fun shownOfThoseThatMix(root: View, place: Rect, here: List<Found>, region: Rect, one: Bitmap, two: Bitmap): Map<Int, BitSet> {
            val pairs = here.indices.flatMap { i -> (0 until i).filter { here[i].run.mixesWith(here[it].run) }.map { it to i } }
            val mixed = pairs.flatMap { it.toList() }.distinct().sorted()
            fun notMeasured(i: Int) {
                if (here[i].problem == null) here[i].problem = NotMeasured.LAYERED
            }
            if (mixed.size > MAX_MIXED) return emptyMap<Int, BitSet>().also { mixed.forEach(::notMeasured) }
            val shown = mixed.associateWith { i ->
                room.steps.take(2L * region.width() * region.height())
                draw(root, place, one, region.left, region.top, TextAs.BLACK, under, only = i).check(here)
                draw(root, place, two, region.left, region.top, TextAs.WHITE, under, only = i).check(here)
                val black = Rows(one)
                val white = Rows(two)
                BitSet().also { for (y in 0 until region.height()) for (x in 0 until region.width()) if (black[x, y] != white[x, y]) it.set(y * region.width() + x) }
            }
            for ((a, b) in pairs) if (shown.getValue(a).intersects(shown.getValue(b))) {
                notMeasured(a)
                notMeasured(b)
            }
            return shown
        }

        /**
         * Finds the letters that have an outline ([Ink.beside]): another run of the very same text, or more than one, that borders at
         * least three quarters of their edge, counted pixel by pixel. A shadow borders about half of it, and a copy that stands
         * beside them or slides past borders little or nothing. The outline has the letters beside it in turn.
         * Where a run is drawn as another's outline, and the pixels do not bear it out, neither is measured.
         */
        private fun outlines(here: List<Found>, region: Rect, letters: Rows, alone: Int, owner: (Int, Int) -> Int) {
            val words = here.map { it.run.text }
            val same = words.groupingBy { it }.eachCount()
            /** Of each pixel at the edge of run [i] that is no letter of its own beyond it: where that is, and whose. */
            fun edges(i: Int, ink: Ink, of: (Int, Int, Int) -> Unit) {
                room.steps.take((16L + 4 * alone) * ink.at.size) // each of the four beside it is looked for in all that were drawn alone
                for (n in ink.at.indices) {
                    val x = ink.at[n] % width - region.left
                    val y = ink.at[n] / width - region.top
                    for (side in 0 until 4) {
                        val bx = x + SIDE_X[side]
                        val by = y + SIDE_Y[side]
                        if (bx !in 0 until region.width() || by !in 0 until region.height()) continue
                        val at = (by + region.top) * width + bx + region.left
                        if (ink.indexOf(at) < 0) of(n, at, owner(bx, by).let { o -> if (o > 0 && o != i + 1 && words[o - 1] == words[i] && here[o - 1].ink.let { it != null && it.indexOf(at) >= 0 }) o else 0 })
                    }
                }
            }
            val around = HashMap<Int, BitSet>() // of a run, those that lie beside its letters as an outline does
            val outlined = BitSet()
            here.forEachIndexed { i, f ->
                val ink = f.ink
                if (ink == null || same.getValue(words[i]) < 2) return@forEachIndexed
                val touched = IntArray(here.size + 1)
                var edge = 0
                edges(i, ink) { _, _, o -> edge++; touched[o]++ }
                if ((edge - touched[0]) * 4L < edge * 3L || edge == 0) return@forEachIndexed
                outlined.set(i)
                for (o in here.indices) if (touched[o + 1] > 0) {
                    around.getOrPut(i, ::BitSet).set(o + 1)
                    around.getOrPut(o, ::BitSet).set(i + 1)
                }
            }
            here.forEachIndexed { i, f ->
                if (f.drew == 0 || same.getValue(words[i]) < 2) return@forEachIndexed
                for (o in 0 until i) if (here[o].drew > 0 && f.run.outlines(here[o].run) && !outlined[if (f.run.stroked) o else i]) for (it in listOf(f, here[o])) if (it.problem == null) it.problem = NotMeasured.OUTLINE_THIN
            }
            for ((i, copies) in around) {
                val ink = here[i].ink!!
                room.kept.take(ink.at.size)
                room.steps.take(16L * ink.at.size)
                // From the edge inwards, each pixel takes what the nearest one has beside it. Of an outline that is the letters it goes
                // round, however near its other side is: it is seen by them where it has the colour of the page.
                val from = IntArray(ink.at.size) { -1 }
                val colours = IntArray(ink.at.size)
                val queue = Ints()
                val contacts = Ints()
                edges(i, ink) { n, at, o ->
                    val copy = copies[o]
                    if (!copy && !outlined[i]) return@edges
                    if (copy) {
                        room.kept.take(1)
                        contacts += at
                    }
                    if (from[n] < 0) queue += n
                    if (copy || from[n] < 0) {
                        from[n] = if (copy) at else ink.at[n]
                        colours[n] = if (copy) letters[at % width - region.left, at / width - region.top] else ink.behind[n]
                    }
                }
                var next = 0
                while (next < queue.size) {
                    val n = queue[next++]
                    for (side in 0 until 4) {
                        val x = ink.at[n] % width + SIDE_X[side]
                        val m = if (x !in 0 until width) -1 else ink.indexOf(ink.at[n] + SIDE_X[side] + SIDE_Y[side] * width)
                        if (m < 0 || from[m] >= 0) continue
                        from[m] = from[n]
                        colours[m] = colours[n]
                        queue += m
                    }
                }
                for (n in from.indices) if (from[n] < 0) { // no letters beside it, or no edge
                    from[n] = ink.at[n]
                    colours[n] = ink.behind[n]
                }
                ink.beside = Beside(from, colours, contacts)
            }
        }

        /** The ink, and the gaps between its letters: the columns that hold none, from its first row to its last. */
        private fun withGaps(at: IntArray, letters: IntArray, backs: IntArray, behind: Rows): Ink {
            val colourAt = HashMap<Int, Int>() // of each column with ink, one of its letters' colours
            for (i in at.indices) colourAt.putIfAbsent(at[i] % width, letters[i])
            val apart = colourAt.keys.sorted().zipWithNext().filter { (a, b) -> b - a > 1 }
            val gaps = Gaps(room)
            val rows = at.last() / width - at.first() / width + 1
            room.steps.take(rows * apart.sumOf { (a, b) -> (b - a).toLong() })
            for (y in at.first() / width..at.last() / width) {
                for ((a, b) in apart) for (x in a + 1 until b) gaps.add(y * width + x, colourAt.getValue(if (x - a < b - x) a else b), behind[x, y])
            }
            return Ink(width, at, letters, backs, gaps, room)
        }

        /** Whether [f], of which no letter was found, still changes a pixel in its box that is not at another run's edge. */
        private fun isOwnChange(f: Found, region: Rect, owner: (Int, Int) -> Int): Boolean = f.changed.any { at ->
            val x = at % width
            val y = at / width
            f.run.box.contains(x + 0.5f, y + 0.5f) && (-1..1).all { dy -> (-1..1).all { dx ->
                val rx = x + dx - region.left
                val ry = y + dy - region.top
                rx !in 0 until region.width() || ry !in 0 until region.height() || owner(rx, ry) == 0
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
         * it leaves. Of a text whose input it takes ([inert]) only the letters it does not paint over are judged: the colours of
         * the others are no longer their own, and nobody can use them there (a dialog's or a sheet's scrim).
         */
        private fun putOver(root: View, place: Rect, inert: List<Boolean>) {
            work.take(2L * width * height) // drawn, and read
            without.eraseColor(Color.TRANSPARENT)
            Canvas(without).drawWindow(root, place.left, place.top)
            val layer = Rows(without)
            fun cover(at: Int) = layer[at % width, at / width]
            found.forEachIndexed { i, f ->
                if (f.gone) return@forEachIndexed
                val before = f.changed.size
                f.leave { Color.alpha(cover(it)) != 255 }
                val scrim = inert[i] && f.isAll { Color.alpha(cover(it)) != 0 }
                val ink = f.ink
                if (ink == null) {
                    if (before > 0 && f.changed.isEmpty()) f.gone = true
                    if (scrim) f.dimmed = true
                    return@forEachIndexed
                }
                ink.keep { Color.alpha(cover(it)) != 255 }
                if (ink.isEmpty) {
                    f.gone = true
                    return@forEachIndexed
                }
                if (scrim) f.dimmed = true
                if (f.dimmed) return@forEachIndexed
                val contacts = ink.beside?.contacts
                if (f.problem == null && contacts != null && (0 until contacts.size).any { Color.alpha(cover(contacts[it])) != 0 }) f.problem = NotMeasured.OUTLINE_COVERED
                if (inert[i]) {
                    ink.keep { Color.alpha(cover(it)) == 0 }
                    f.leave { Color.alpha(cover(it)) == 0 }
                    if (ink.isEmpty) f.dimmed = true
                } else {
                    ink.veil(::cover)
                }
            }
            for (f in found) if (f.gone) {
                room.kept.give(f.changed.size + (f.ink?.size ?: 0))
                f.ink = null
                f.changed = IntArray(0)
            }
        }

        /** Keeps of what the text changes only the pixels [which] says. */
        private inline fun Found.leave(which: (Int) -> Boolean) {
            val before = changed.size
            changed = changed.only(which)
            room.kept.give(before - changed.size)
        }
    }
}

/** The four pixels beside one. */
private val SIDE_X = intArrayOf(-1, 1, 0, 0)
private val SIDE_Y = intArrayOf(0, 0, -1, 1)

/** The runs whose place is not known: they are left in every drawing. */
private val WHERE_UNKNOWN = setOf<NotMeasured?>(NotMeasured.PATH, NotMeasured.GLYPHS, NotMeasured.RECORDING)

internal fun drawnText(windows: List<View>, preview: View): DrawnText = DrawnText.of(windows, preview)
