package agency.izzy.ds.kit

import java.security.MessageDigest

/**
 * The Kotlin side of izzy-ds's render matrix (`izzy-ds-render-matrix.json`, `src/adapters/android/tokens/matrix.ts`) and
 * of one rendered unit's result (`src/adapters/android/render-results.ts`), with the same field names. The JSON format is
 * described in izzy-ds's `test/fixtures/android/rendered/example/README.md`.
 */
data class RenderConfig(val brand: String, val appearance: String, val direction: String, val textSize: String, val locale: String)

data class MatrixConfig(
    val key: String,
    val config: RenderConfig,
    val qualifier: String,
    val fontScale: Double,
    val night: Boolean,
    val tiers: List<String>,
    val screenshotEngine: String,
)

data class RenderMatrix(
    val version: Int,
    val defaultBrand: String,
    val brands: List<String>,
    val appearances: List<String>,
    val configs: List<MatrixConfig>,
)

/** Roborazzi's verdict on a capture, copied from its `CaptureResult`; paths as Roborazzi reports them. */
data class RoborazziVerdict(val type: String, val diffPercentage: Double?, val golden: String?, val actual: String?, val compare: String?)

/** This run's capture, [path] relative to the run folder; [roborazzi] is null on the emulator. */
data class ScreenshotRecord(val path: String, val roborazzi: RoborazziVerdict?)

/**
 * One piece of text as it was painted (a line, or a part of one with its own style): the kit measures, izzy-ds judges.
 * [ratio] is not rounded: the contrast that holds over the weakest patch of the text's ink, a quarter of an em of columns
 * that hold ink over a quarter of the height of an x, and [foreground] and [background] (`#rrggbb`) are a pair of that patch. [window] is 1 for the preview's own window, then 2
 * and on in the order they are drawn, as in [AtfResult.element]. [inactive]: the text belongs to a disabled element.
 * [sizeSp] is the declared size, not rounded, without the user's font scale, and never larger than the truth. [bold] is false when
 * the weight is unknown ([weightKnown] false: no layout in the semantics says which place in it the piece has). [elementName] is what a
 * spec's exception may call it by ([ElementNames.ofText]), `null` when nothing names it. [outlinedRatio]: where the same words are
 * drawn a second time around these letters, as an outline is (it borders three quarters of their edge or more), the ratio they have
 * when that copy counts as what lies beside them; `null` without one, and where it adds nothing. [ratio] is then not all people see of the letters.
 */
data class MeasuredText(
    val text: String,
    val element: String,
    val window: Int,
    val inactive: Boolean,
    val sizeSp: Double,
    val bold: Boolean,
    val weightKnown: Boolean,
    val foreground: String,
    val background: String,
    val ratio: Double,
    val elementName: TextName? = null,
    val outlinedRatio: Double? = null,
)

/** Text whose contrast could not be measured: [reason] is one of [NotMeasured]'s ids, [detail] says it in words. [text] is empty where its words are not known. */
data class UnmeasuredText(val text: String, val element: String, val window: Int, val reason: String, val detail: String)

/**
 * The [text] that [count] elements of the unit lay out, and how many of them were [measured] whole and are not inactive: all the
 * letters they have, none cut off by a clip, an ellipsis or the edge of the screen, or hidden. [digest]: [digestOfCut] the text.
 * [outlined]: the lowest ratio, alone, of their pieces that have an outline ([MeasuredText.outlinedRatio]); `null` without one.
 */
data class ElementText(val text: String, val count: Int, val measured: Int, val digest: String? = null, val outlined: Double? = null)

/** The longest text that is written; a longer one is cut to one more, so that izzy-ds can tell (`MAX_TEXT` in `render-results.ts`). */
const val MAX_TEXT = 200

/** Cut to one more than [MAX_TEXT], or to two more where one would leave half a character: an emoji takes two. */
internal fun cutText(text: String) = text.take(if (text.length > MAX_TEXT + 1 && text[MAX_TEXT].isHighSurrogate() && text[MAX_TEXT + 1].isLowSurrogate()) MAX_TEXT + 2 else MAX_TEXT + 1)

/** What counts as white space between words, as izzy-ds has it too: the languages' own lists differ (`WHITE_SPACE` in `text-contrast.ts`, compared by its test). */
internal const val WHITE_SPACE = "\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

/** A text as izzy-ds compares two (`asCompared` in `text-contrast.ts`): a line break or a run of spaces is one space, and there is none around it. */
private fun sameWords(text: String) = text.split(*WHITE_SPACE.toCharArray()).filter(String::isNotEmpty).joinToString(" ")

/** What tells two texts apart, however long they are: the digest of [sameWords] (`textDigest` in `text-contrast.ts`). */
internal fun digestOf(text: String): String = "sha256:" + MessageDigest.getInstance("SHA-256").digest(sameWords(text).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(java.util.Locale.ROOT, it) }

/** [digestOf] a text that is written cut, `null` for one that is written whole. */
internal fun digestOfCut(text: String): String? = if (text.length > MAX_TEXT) digestOf(text) else null

/**
 * The contrast of a unit's text as drawn. [strayPixels] counts pixels that belong to text but lie where no measured text
 * is: above 0 a text was measured at a wrong place, and nothing in [texts] can be relied on. [elements]: the texts the
 * elements say, which is what ATF knows a text by ([AtfResult.elementText]). [behindDim]: how many pieces of text were
 * left out because a window above dims them: such a window is modal, and what is under it can't be used. [problem] says why
 * the measurement was not completed, and then there is nothing else; `null` when it was.
 */
data class TextContrast(val texts: List<MeasuredText>, val notVerified: List<UnmeasuredText>, val strayPixels: Int, val elements: List<ElementText> = emptyList(), val behindDim: Int = 0, val problem: String? = null)

/** Why a text was not measured. */
enum class NotMeasured(val id: String) {
    EMOJI("emoji"),
    COLOUR_FILTER("colour-filter"),
    SHADOW("shadow"),
    ROTATED("rotated"),
    PATH("text-on-path"),
    GLYPHS("glyphs"),
    NO_BACKGROUND("no-background"),
    DRAWN_DIFFERENTLY("drawn-differently"),
    RECORDING("recording"),
    OWN_LAYER("own-layer"),
    UNSEEN("unseen"),
    OWNER("owner"),
    NO_INK("no-ink"),
    MASKED("masked"),
    LAYERED("layered"),
    OUTLINE_COVERED("outline-covered"),
    OUTLINE_THIN("outline-thin"),
    TOO_LARGE("too-large"),
}

/**
 * One rendered unit: a component state in one matrix configuration. [a11y], [a11yCompleted] and [a11yChecksRun] are null
 * together, when ATF did not run; [textContrast] is null when the text was not measured (always on the emulator); [error] is the throwable's text when rendering failed. Serialised by [resultJson] with
 * `"version": 1`.
 */
data class RenderUnitResult(
    val run: String,
    val engine: String,
    val component: String,
    val state: String,
    val matrixKey: String,
    val screenshot: ScreenshotRecord?,
    val a11y: List<AtfResult>?,
    val a11yCompleted: Boolean?,
    val a11yChecksRun: Int?,
    val textContrast: TextContrast?,
    val pseudoApplied: Boolean?,
    val error: String?,
)
