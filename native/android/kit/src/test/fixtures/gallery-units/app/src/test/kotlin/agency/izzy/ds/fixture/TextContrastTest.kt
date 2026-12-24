// test input: planted texts, weak and strong, and what the kit's own measurement says of each (issue #167). "Weak" here is
// a patch of at least a quarter of an em under WCAG's ratio; the need is 4.5:1 unless a case says 3:1.
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.DrawnText
import agency.izzy.ds.kit.MeasuredText
import agency.izzy.ds.kit.TextContrast
import agency.izzy.ds.kit.TextName
import agency.izzy.ds.kit.drawnText
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.inspector.WindowInspector
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-440dpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TextContrastTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()
    private var shown by mutableStateOf<@Composable () -> Unit>({})
    private var turn by mutableStateOf(0)
    private var started = false

    private val ink = Color(0xFF222222)
    private val dark = Color(0xFF555555) // ink on it is 2.13:1
    private val words = "Illegible in part, all of it?"

    private fun measure(content: @Composable () -> Unit): TextContrast {
        if (!started) compose.setContent { key(turn) { Box(Modifier.background(Color.White).padding(8.dp)) { shown() } } }
        started = true
        compose.runOnUiThread { shown = content; turn += 1 }
        compose.waitForIdle()
        return compose.runOnUiThread<TextContrast> {
            val windows: List<View> = WindowInspector.getGlobalWindowViews()
            drawnText(windows, windows.first()).contrast
        }.also { assertEquals("stray pixels", 0, it.strayPixels) }
    }

    private fun one(content: @Composable () -> Unit): MeasuredText =
        measure(content).let { c -> c.texts.singleOrNull() ?: error("not one measured text: $c") }

    /** The lowest ratio over the lines of one text. */
    private fun lowest(content: @Composable () -> Unit): Double = measure(content).texts.minOf { it.ratio }

    @Composable
    private fun On(size: Int = 16, behind: Modifier) = Box(behind) { BasicText(words, style = TextStyle(color = ink, fontSize = size.sp)) }

    private fun stripe(at: Float, wide: Float, colour: Color = dark) =
        Modifier.drawBehind { drawRect(colour, Offset(size.width * at, 0f), Size(wide.dp.toPx(), size.height)) }

    private fun part(from: Float, to: Float) = Modifier.drawBehind { drawRect(dark, Offset(size.width * from, 0f), Size(size.width * (to - from), size.height)) }

    private fun chessboard(square: Float) = Modifier.drawBehind {
        val s = square.dp.toPx()
        for (y in 0..(size.height / s).toInt()) for (x in 0..(size.width / s).toInt()) if ((x + y) % 2 == 0) drawRect(dark, Offset(x * s, y * s), Size(s, s))
    }

    private fun sharedCases() {
        val weak = linkedMapOf<String, Pair<Double, @Composable () -> Unit>>(
            "flat" to (4.5 to { BasicText(words, style = TextStyle(color = Color(0xFF999999), fontSize = 16.sp)) }),
            "right half" to (4.5 to { On(behind = part(0.5f, 1f)) }),
            "last tenth" to (4.5 to { On(behind = part(0.9f, 1f)) }),
            "lower half of each letter" to (4.5 to { On(behind = Modifier.drawBehind { drawRect(dark, Offset(0f, size.height * 0.6f), Size(size.width, size.height * 0.4f)) }) }),
            "gradient behind" to (4.5 to { On(behind = Modifier.background(Brush.horizontalGradient(listOf(Color.White, ink)))) }),
            "gradient from top to bottom" to (4.5 to { On(behind = Modifier.background(Brush.verticalGradient(listOf(Color.White, ink)))) }),
            "gradient in the text" to (4.5 to { BasicText(words, style = TextStyle(brush = Brush.horizontalGradient(listOf(Color.Black, Color.White)), fontSize = 16.sp)) }),
            "8 dp chessboard" to (4.5 to { On(behind = chessboard(8f)) }),
            "many-coloured picture" to (4.5 to { Box { Image(picture().asImageBitmap(), null, Modifier.matchParentSize(), contentScale = ContentScale.FillBounds); BasicText(words, style = TextStyle(color = ink, fontSize = 16.sp)) } }),
        )
        val fine = linkedMapOf<String, Pair<Double, @Composable () -> Unit>>(
            "flat" to (4.5 to { On(behind = Modifier) }),
            "light gradient behind" to (4.5 to { On(behind = Modifier.background(Brush.horizontalGradient(listOf(Color.White, Color(0xFFBBBBBB))))) }),
            "gradient in the text" to (4.5 to { BasicText(words, style = TextStyle(brush = Brush.horizontalGradient(listOf(Color.Black, Color(0xFF666666))), fontSize = 16.sp)) }),
            "1 dp rule across" to (4.5 to { On(behind = Modifier.drawBehind { drawRect(dark, Offset(0f, size.height * 0.6f), Size(size.width, 1.dp.toPx())) }) }),
        )
        for (at in listOf(0f, 0.3f, 0.52f, 0.77f)) {
            for ((size, glyph) in listOf(11 to 6f, 16 to 8f, 16 to 12f, 28 to 14f)) weak["$size sp, a stripe of $glyph dp at $at"] = (if (size == 28) 3.0 else 4.5) to { On(size, stripe(at, glyph, if (size == 28) Color(0xFF333333) else dark)) }
            for (size in listOf(11, 16, 28)) fine["$size sp, a cursor of 2 dp at $at"] = (if (size == 28) 3.0 else 4.5) to { On(size, stripe(at, 2f, if (size == 28) Color(0xFF333333) else dark)) }
            fine["a rule of 1 dp at $at"] = 4.5 to { On(16, stripe(at, 1f)) }
        }
        val wrong = weak.mapNotNull { (name, case) -> lowest(case.second).takeIf { it >= case.first }?.let { "missed: $name ($it)" } } +
            fine.mapNotNull { (name, case) -> lowest(case.second).takeIf { it < case.first }?.let { "false: $name ($it)" } }
        assertEquals(emptyList<String>(), wrong)
    }

    /** A picture of many colours, light on the left and dark on the right, made here: the repository has no photograph. */
    private fun picture(): Bitmap = Bitmap.createBitmap(600, 60, Bitmap.Config.ARGB_8888).also { b ->
        for (y in 0 until b.height) for (x in 0 until b.width) {
            val light = 255 - 200 * x / b.width
            b.setPixel(x, y, android.graphics.Color.rgb((light - x * 7 % 40).coerceIn(0, 255), (light - y * 5 % 40).coerceIn(0, 255), (light - (x + y) * 3 % 40).coerceIn(0, 255)))
        }
    }

    @Test
    fun plantedWeakTextsAreFoundAndFineOnesPass() = sharedCases()

    @Test
    @Config(qualifiers = "w411dp-h891dp-160dpi")
    fun plantedWeakTextsAreFoundAndFineOnesPassAtLowDensity() = sharedCases()

    @Test
    fun theColourIsTheOneThatIsPainted() {
        val grey = Color(0xFF777777)
        one { BasicText("Plain", style = TextStyle(color = grey, fontSize = 14.sp)) }.let {
            assertEquals(listOf("Plain", "#777777", "#ffffff", 14.0, false, true, false, 1), listOf(it.text, it.foreground, it.background, it.sizeSp, it.bold, it.weightKnown, it.inactive, it.window))
            assertEquals(4.478, it.ratio, 0.001)
        }
        assertEquals("a fade", 4.0, one { BasicText("Faded", Modifier.alpha(0.5f), TextStyle(color = Color.Black)) }.ratio, 0.1) // 21:1 without it
        assertEquals("a veil drawn over the text", 3.95, one { Box(Modifier.drawWithContent { drawContent(); drawRect(Color.White.copy(alpha = 0.5f)) }) { BasicText("Veiled", style = TextStyle(color = Color.Black)) } }.ratio, 0.1)
        assertEquals("hidden from the semantics", "#777777", one { BasicText("HIDDEN", Modifier.clearAndSetSemantics { }, TextStyle(color = grey)) }.foreground)
        assertEquals("on a canvas", "#777777", one { val m = rememberTextMeasurer(); Box(Modifier.size(80.dp).drawBehind { drawText(m, "Drawn", style = TextStyle(color = grey)) }) }.foreground)
        assertEquals("a View", "#777777", one { AndroidView({ TextView(it).apply { text = "View"; setTextColor(0xFF777777.toInt()) } }) }.foreground)
        assertEquals("the colour of its background", 1.0, one { Box(Modifier.background(grey)) { BasicText("Same", style = TextStyle(color = grey)) } }.ratio, 0.0)
    }

    @Test
    fun textNobodySeesIsNotReported() {
        for (hidden in listOf<@Composable () -> Unit>(
            { BasicText("Gone", Modifier.alpha(0f)) },
            { BasicText("Clear", style = TextStyle(color = Color.Transparent)) },
            { Box(Modifier.drawWithContent { drawContent(); drawRect(Color.White) }) { BasicText("Covered") } },
            { BasicText("   ") },
        )) assertEquals(TextContrast(emptyList(), emptyList(), 0), measure(hidden))
    }

    @Test
    fun onlyTheTextOfADisabledElementIsInactive() {
        val c = measure {
            Box {
                Box(Modifier.size(200.dp, 40.dp).semantics { disabled(); role = Role.Button }) { BasicText("Off") }
                BasicText("Over it", Modifier.padding(start = 100.dp))
            }
        }
        assertEquals(mapOf("Off" to true, "Over it" to false), c.texts.associate { it.text to it.inactive })
        assertTrue(c.texts.first { it.text == "Off" }.element, c.texts.first { it.text == "Off" }.element.startsWith("Button at "))
        assertEquals(true, one { Box(Modifier.semantics { disabled() }) { BasicText("OFF", Modifier.clearAndSetSemantics { }) } }.inactive)
    }

    @Test
    fun theWeightIsTheLayoutsAndUnknownIsRegular() {
        fun boldOf(content: @Composable () -> Unit) = measure(content).texts.map { Triple(it.text, it.bold, it.weightKnown) }
        assertEquals(listOf(Triple("Bold", true, true)), boldOf { BasicText("Bold", style = TextStyle(fontWeight = FontWeight.Bold)) })
        assertEquals(listOf(Triple("Semi", false, true)), boldOf { BasicText("Semi", style = TextStyle(fontWeight = FontWeight.SemiBold)) })
        assertEquals(listOf(Triple("BOLD", false, false)), boldOf { BasicText("BOLD", Modifier.clearAndSetSemantics { }, TextStyle(fontWeight = FontWeight.Bold)) })
        assertEquals(
            listOf(Triple("base ", false, true), Triple("strong", true, true)),
            boldOf { BasicText(buildAnnotatedString { append("base "); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("strong") } }) },
        )
    }

    private fun sizes() = listOf(
        one { BasicText("Sp", style = TextStyle(fontSize = 14.sp)) }.sizeSp,
        one { BasicText("SP", Modifier.clearAndSetSemantics { }, TextStyle(fontSize = 14.sp)) }.sizeSp,
        one { BasicText("Dp", style = TextStyle(fontSize = with(LocalDensity.current) { 24.dp.toSp() })) }.sizeSp,
        one { BasicText("Big", Modifier.graphicsLayer { scaleX = 1.5f; scaleY = 1.5f }, TextStyle(fontSize = 14.sp)) }.sizeSp,
        one { BasicText("Auto", Modifier.size(60.dp), autoSize = TextAutoSize.StepBased(minFontSize = 14.sp, maxFontSize = 14.sp)) }.sizeSp,
    )

    @Test
    fun theSizeIsTheDeclaredOne() = assertEquals(listOf(14.0, 14.0, 24.0, 21.0, 14.0), sizes())

    /** Android scales sp non-linearly here: 14 sp is drawn as about 26 dp. A size in dp doesn't follow, so it reads smaller: never laxer. */
    @Test
    fun theUsersFontScaleMakesNoTextLarge() {
        org.robolectric.RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        val s = sizes()
        assertEquals(listOf(14.0, 14.0, 21.0, 14.0), listOf(s[0], s[1], s[3], s[4]))
        assertTrue("24 dp read as ${s[2]} sp", s[2] < 24.0)
    }

    @Test
    fun textInOtherWindowsHasTheScreenAndTheScrimBehindIt() {
        val c = measure {
            Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("under", style = TextStyle(color = Color(0xFF777777))) }
            Dialog(onDismissRequest = {}) { BasicText("on the scrim", style = TextStyle(color = Color.White)); Popup { Box(Modifier.background(Color.Black)) { BasicText("in the popup", style = TextStyle(color = Color.White)) } } }
        }
        assertEquals(listOf(Triple("under", 1, "#ffffff"), Triple("on the scrim", 2, "#666666"), Triple("in the popup", 3, "#000000")), c.texts.map { Triple(it.text, it.window, it.background) })
    }

    private fun reasons(content: @Composable () -> Unit) = measure(content).let { c -> c.texts.map { it.text } to c.notVerified.map { it.text to it.reason } }

    @Test
    fun whatTheCanvasCannotAccountForIsNotVerified() {
        assertEquals(emptyList<String>() to listOf("\uD83C\uDF89" to "emoji"), reasons { BasicText("\uD83C\uDF89", style = TextStyle(color = Color.White, fontSize = 24.sp)) })
        assertEquals(listOf("Hi \uD83C\uDF89") to listOf("Hi \uD83C\uDF89" to "emoji"), reasons { BasicText("Hi \uD83C\uDF89", style = TextStyle(color = Color.Black, fontSize = 24.sp)) })
        assertEquals(emptyList<String>() to listOf("Tinted" to "colour-filter"), reasons { BasicText("Tinted", Modifier.graphicsLayer { colorFilter = ColorFilter.tint(Color.White) }) })
        assertEquals(emptyList<String>() to listOf("Shadow" to "shadow"), reasons { BasicText("Shadow", style = TextStyle(color = Color.White, shadow = Shadow(Color.Black, Offset(1f, 1f), 2f))) })
        assertEquals(emptyList<String>() to listOf("Turned" to "rotated"), reasons { BasicText("Turned", Modifier.padding(40.dp).graphicsLayer { rotationZ = 30f }) })
    }

    /** What the software drawing leaves out (a blur) shows only in the capture, so each piece is compared with it. */
    @Test
    fun aTextTheCaptureShowsOtherwiseIsNotVerified() {
        measure { BasicText("Compared", style = TextStyle(color = Color.Black)) }
        val root = compose.activity.window.decorView
        val drawn = compose.runOnUiThread<DrawnText> { drawnText(listOf(root), root) }
        val picture = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
        compose.runOnUiThread { root.draw(Canvas(picture)) }
        val files = File.createTempFile("capture", ".png")
        fun against(b: Bitmap) = files.also { f -> f.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) } }.let { drawn.against(it) }
        assertEquals("the same picture changes nothing", drawn.contrast, against(picture))
        assertEquals("no-capture", drawn.against(null).notVerified.single().reason)
        assertEquals("no-capture", against(Bitmap.createBitmap(10, 10, Bitmap.Config.ARGB_8888)).notVerified.single().reason)
        picture.eraseColor(android.graphics.Color.WHITE) // the text is gone from it
        against(picture).let { c -> assertEquals(emptyList<MeasuredText>() to listOf("drawn-differently"), c.texts to c.notVerified.map { it.reason }) }
        files.delete()
    }

    // -- the names an exception may call a text by

    /** The name of each measured piece, by its words. */
    private fun names(content: @Composable () -> Unit): Map<String, TextName?> = measure(content).texts.associate { it.text.trim() to it.elementName }

    @Composable
    private fun Words(text: String, modifier: Modifier = Modifier) = BasicText(text, modifier, TextStyle(color = ink, fontSize = 16.sp))

    private fun merging(tag: String?) = (if (tag == null) Modifier else Modifier.testTag(tag)).semantics(mergeDescendants = true) {}

    @Test
    fun aTextGoesByItsOwnTagElseByThatOfTheElementThatMergesIt() {
        assertEquals(mapOf("own" to TextName("label", 1, 1)), names { Box(merging("pay")) { Words("own", Modifier.testTag("label")) } })
        assertEquals(mapOf("merged" to TextName("pay", 1, 1)), names { Box(merging("pay")) { Box { Words("merged") } } })
        assertEquals("a tag on the whole screen names no text of it", mapOf("one" to null, "two" to null), names { Column(Modifier.testTag("screen")) { Words("one"); Words("two") } })
        assertEquals("the nearest one that merges has no tag", mapOf("inner" to null), names { Box(merging("card")) { Box(merging(null)) { Words("inner") } } })
    }

    @Test
    fun aNameSaysHowManyElementsAndHowManyTextsItLeadsTo() {
        assertEquals(mapOf("title" to TextName("row", 1, 2), "subtitle" to TextName("row", 1, 2)), names { Column(merging("row")) { Words("title"); Words("subtitle") } })
        assertEquals(
            mapOf("title" to TextName("title", 1, 1), "subtitle" to TextName("row", 1, 1)),
            names { Column(merging("row")) { Words("title", Modifier.testTag("title")); Words("subtitle") } },
        )
        assertEquals(mapOf("a" to TextName("same", 2, 2), "b" to TextName("same", 2, 2)), names { Column { Words("a", Modifier.testTag("same")); Words("b", Modifier.testTag("same")) } })
        assertEquals(
            "a text in another window counts", mapOf("here" to TextName("same", 2, 2), "there" to TextName("same", 2, 2)),
            names { Words("here", Modifier.testTag("same")); Popup { Box(Modifier.background(Color.White)) { Words("there", Modifier.testTag("same")) } } },
        )
    }

    @Test
    fun aTextHiddenFromTheSemanticsGoesByTheElementThatShowsIt() {
        val hidden = Modifier.clearAndSetSemantics {}
        assertEquals(mapOf("label" to TextName("pay", 1, 1)), names { Box(merging("pay")) { Words("label", hidden) } })
        assertEquals(mapOf("one" to TextName("pay", 1, 2), "two" to TextName("pay", 1, 2)), names { Column(merging("pay")) { Words("one", hidden); Words("two", hidden) } })
        assertEquals(mapOf("seen" to TextName("pay", 1, 2), "hidden" to TextName("pay", 1, 2)), names { Column(merging("pay")) { Words("seen"); Words("hidden", hidden) } })
        assertEquals(mapOf("label" to TextName("logo", 1, 1)), names { Box(Modifier.clearAndSetSemantics { testTag = "logo" }) { Words("label") } })
        assertEquals(mapOf("label" to null), names { Box(Modifier.testTag("screen")) { Words("label", hidden) } })
    }

    @Test
    fun everyPieceOfOneTextHasItsName() {
        val lines = measure { Words("one two three four five six", Modifier.width(80.dp).testTag("long")) }.texts
        assertTrue("more than one line: $lines", lines.size > 1)
        assertEquals(setOf(TextName("long", 1, 1)), lines.map { it.elementName }.toSet())
        val cut = one { BasicText("one two three four five six", Modifier.width(80.dp).testTag("cut"), TextStyle(color = ink, fontSize = 16.sp), overflow = TextOverflow.Ellipsis, maxLines = 1) }
        assertEquals(TextName("cut", 1, 1), cut.elementName)
    }

    @Test
    fun aViewsTextGoesByTheViewsId() {
        fun view(id: Int) = one { AndroidView({ TextView(it).apply { text = "of a view"; textSize = 16f; setTextColor(0xFF222222.toInt()); this.id = id } }) }.elementName
        assertEquals(TextName("android:id/text1", 1, 1), view(android.R.id.text1))
        assertEquals(null, view(View.NO_ID))
    }
}
