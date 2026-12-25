// test input: planted texts, weak and strong, and what the kit's own measurement says of each (issue #167). "Weak" here is
// a patch of at least a quarter of an em under WCAG's ratio; the need is 4.5:1 unless a case says 3:1.
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.AtfResult
import agency.izzy.ds.kit.DrawnText
import agency.izzy.ds.kit.MeasuredText
import agency.izzy.ds.kit.TextContrast
import agency.izzy.ds.kit.TextName
import agency.izzy.ds.kit.cutText
import agency.izzy.ds.kit.digestOf
import agency.izzy.ds.kit.drawnText
import agency.izzy.ds.kit.runJvmAtfInWindows
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.RectF
import android.view.View
import android.view.WindowManager.LayoutParams
import android.view.inspector.WindowInspector
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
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
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.text
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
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
        }.also { assertEquals("stray pixels", 0 to null, it.strayPixels to it.problem) }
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
            // at the start and 11 sp a cursor covers all of the I, which is a letter nobody can read
            for (size in if (at == 0f) listOf(16, 28) else listOf(11, 16, 28)) fine["$size sp, a cursor of 2 dp at $at"] = (if (size == 28) 3.0 else 4.5) to { On(size, stripe(at, 2f, if (size == 28) Color(0xFF333333) else dark)) }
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
        )) assertEquals(TextContrast(emptyList(), emptyList(), 0), measure(hidden).copy(elements = emptyList()))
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
        assertEquals(listOf(Triple("on the scrim", 2, "#666666"), Triple("in the popup", 3, "#000000")), c.texts.map { Triple(it.text, it.window, it.background) })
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

    /** A turned, shadowed or masked text in the colour of the page changes no pixel, and nobody can read it: it is told, unless letters of any colour would not be seen there. */
    @Test
    fun aTextNobodyCanReadIsToldAndOneNobodyCanSeeIsNot() {
        val none = emptyList<String>()
        val turned = Modifier.padding(40.dp).graphicsLayer { rotationZ = 30f }
        fun shadowed(colour: Color, shade: Color) = TextStyle(color = colour, shadow = Shadow(shade, Offset(1f, 1f), 2f))
        fun masked(over: Int): @Composable () -> Unit = {
            DrawnView { c ->
                c.save()
                c.clipShader(android.graphics.LinearGradient(0f, 0f, 400f, 0f, 0x40000000, 0xBF000000.toInt(), android.graphics.Shader.TileMode.CLAMP))
                c.drawText("Label", 5f, 50f, paint())
                c.restore()
                c.drawColor(over)
            }
        }
        fun under(cover: Color, text: @Composable () -> Unit): @Composable () -> Unit = { Box { text(); Box(Modifier.matchParentSize().background(cover)) } }
        val white = Color.White
        val half = white.copy(alpha = 0.5f)
        val told = linkedMapOf<String, Pair<Pair<String, String>, @Composable () -> Unit>>(
            "turned" to (("Turned" to "rotated") to { BasicText("Turned", turned, TextStyle(color = white)) }),
            "shadowed" to (("Shadow" to "shadow") to { BasicText("Shadow", style = shadowed(white, white)) }),
            "turned, under a veil" to (("Turned" to "rotated") to under(half) { BasicText("Turned", turned, TextStyle(color = white)) }),
            "shadowed, under a veil" to (("Shadow" to "shadow") to under(half) { BasicText("Shadow", Modifier.padding(20.dp), shadowed(white, white)) }),
            "masked, under a veil" to (("Label" to "masked") to masked(0x80FFFFFF.toInt())),
        )
        for ((name, case) in told) assertEquals(name, none to listOf(case.first), reasons(case.second))
        val silent = linkedMapOf<String, @Composable () -> Unit>(
            "turned, under a box" to under(white) { BasicText("Turned", turned, TextStyle(color = ink)) },
            "shadowed, under a box" to under(white) { BasicText("Shadow", Modifier.padding(20.dp), shadowed(ink, Color.Black)) },
            "masked, under a box" to masked(android.graphics.Color.WHITE),
            "turned, in a colour of alpha 0" to { BasicText("Turned", turned, TextStyle(color = Color.Transparent)) },
        )
        for ((name, content) in silent) assertEquals(name, none to emptyList<Pair<String, String>>(), reasons(content))
        val crowd = measure {
            DrawnView { c ->
                val page = paint().apply { color = android.graphics.Color.WHITE }
                c.drawText("Label", 5f, 50f, android.graphics.Paint(page).apply { setShadowLayer(2f, 1f, 1f, android.graphics.Color.WHITE) })
                repeat(25) { c.drawText("Label", 5f, 50f, android.graphics.Paint(page).apply { alpha = 128 }) }
            }
        }
        assertEquals("under more texts than are drawn alone, nobody can say", 1, crowd.notVerified.count { it.reason == "shadow" })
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
        val none = TextContrast(emptyList(), emptyList(), 0)
        assertEquals(none.copy(problem = "there is no capture to compare the measurement with"), drawn.against(null))
        assertEquals(none.copy(problem = "there is no capture to compare the measurement with"), drawn.against(File(files.path + ".gone")))
        assertEquals(none.copy(problem = "the capture is 10x10, the screen ${root.width}x${root.height}, so the two can't be compared"), against(Bitmap.createBitmap(10, 10, Bitmap.Config.ARGB_8888)))
        picture.eraseColor(android.graphics.Color.WHITE) // the text is gone from it
        against(picture).let { c -> assertEquals(emptyList<MeasuredText>() to listOf("drawn-differently"), c.texts to c.notVerified.map { it.reason }) }
        files.delete()
    }

    // -- the second review's inputs (#210)

    /** Two labels at one place, as one gives way to the other in an animation: neither lends the other its weight or size. */
    @Test
    fun labelsAtOnePlaceDoNotLendEachOtherTheirWeight() {
        val c = measure {
            Box {
                for (weight in listOf(FontWeight.Bold, FontWeight.Normal)) BasicText("Save", style = TextStyle(color = Color(0xFF777777), fontSize = 20.sp, fontWeight = weight))
            }
        }
        assertTrue("$c", c.texts.isNotEmpty())
        assertEquals(c.texts.map { Triple(it.text, false, false) }, c.texts.map { Triple(it.text, it.bold, it.weightKnown) })
        val same = measure { Box { repeat(2) { BasicText("Save", style = TextStyle(color = Color(0xFF777777), fontSize = 20.sp, fontWeight = FontWeight.Bold)) } } }
        assertTrue("two that agree keep their weight: $same", same.texts.isNotEmpty() && same.texts.all { it.bold && it.weightKnown })
    }

    private fun wholly(content: @Composable () -> Unit) = measure(content).elements.map { Triple(it.text, it.count, it.measured) }

    /** An estimate of the framework is about all the text of an element, so a piece of it that was not measured counts. */
    @Test
    fun anElementIsMeasuredOnlyWhenAllItsTextIs() {
        val style = TextStyle(color = ink, fontSize = 16.sp)
        fun raised(shadow: Shadow?) = buildAnnotatedString { append("10 m"); withStyle(SpanStyle(baselineShift = BaselineShift.Superscript, shadow = shadow)) { append("2") } }
        assertEquals("a shadowed superscript", listOf(Triple("10 m2", 1, 0)), wholly { BasicText(raised(Shadow(Color.Black, Offset(1f, 1f), 2f)), style = style) })
        assertEquals("pieces", listOf(Triple("base strong", 1, 1)), wholly { BasicText(buildAnnotatedString { append("base "); withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("strong") } }, style = style) })
        assertEquals("more than one line", listOf(Triple("$words $words\n$words", 1, 1)), wholly { BasicText("$words $words\n$words", Modifier.width(120.dp), style) })
        assertEquals("cut", listOf(Triple("$words $words", 1, 0)), wholly { BasicText("$words $words", Modifier.width(120.dp), style, overflow = TextOverflow.Ellipsis, maxLines = 2) })
    }

    /** A capture of the preview alone can show a sliver of a text, or nothing of it: only what it shows can bear the measurement out. */
    @Test
    fun theCaptureBearsOutOnlyWhatItShows() {
        lateinit var edge: View
        measure {
            Column {
                Box {
                    BasicText("Compared", style = TextStyle(color = Color.Black, fontSize = 16.sp))
                    AndroidView({ View(it).also { v -> edge = v } }, Modifier.size(8.dp, 24.dp))
                }
                BasicText("Below it", style = TextStyle(color = Color.Black, fontSize = 16.sp))
            }
        }
        val root = compose.activity.window.decorView
        val whole = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
        compose.runOnUiThread { root.draw(Canvas(whole)) }
        val at = IntArray(2).also(edge::getLocationInWindow)
        fun against(b: Bitmap): TextContrast {
            val file = File.createTempFile("capture", ".png")
            file.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
            return compose.runOnUiThread<DrawnText> { drawnText(listOf(root), edge) }.against(file).also { file.delete() }
        }
        val sliver = Bitmap.createBitmap(whole, at[0], at[1], edge.width, edge.height)
        assertEquals("the text the capture does not show is no verified one", listOf("Compared") to emptyList<String>(), against(sliver).let { c -> c.texts.map { it.text } to c.notVerified.map { it.reason } })
        val blank = Bitmap.createBitmap(edge.width, edge.height, Bitmap.Config.ARGB_8888).also { it.eraseColor(android.graphics.Color.WHITE) }
        assertEquals("all that it shows is otherwise", emptyList<String>() to listOf("drawn-differently"), against(blank).let { c -> c.texts.map { it.text } to c.notVerified.map { it.reason } })
    }

    /** What a dimmed window leaves of the texts under it is told; a text the window covers was not left. */
    @Test
    fun aTextTheWindowAboveCoversIsNotCountedAsBehindItsDim() {
        val c = measure {
            Column(Modifier.fillMaxSize()) { Words("At the top"); Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { Words("In the middle") } }
            Dialog(onDismissRequest = {}) { Box(Modifier.size(300.dp).background(Color.White)) }
        }
        assertEquals(1 to emptyList<String>(), c.behindDim to c.texts.map { it.text })
    }

    /** A letter is what WCAG's technique G18 asks the ratio of, so one that nobody can read counts however thin it is. */
    @Test
    @Config(qualifiers = "w411dp-h891dp-160dpi")
    fun aLetterThatIsWeakAsAWholeFailsTheText() {
        fun on(text: String, letter: Int, style: TextStyle) = lowest {
            var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
            BasicText(text, Modifier.drawBehind { laid?.getBoundingBox(letter)?.let { b -> drawRect(Color(0xFF333333), Offset(b.left, 0f), Size(b.width, size.height)) } }, style, onTextLayout = { laid = it })
        }
        val thin = TextStyle(color = Color.Black, fontSize = 16.sp, fontWeight = FontWeight.Thin)
        for ((text, letter) in listOf("I agree" to 0, "To sign in" to 8, "Is it so?" to 3)) for (style in listOf(thin, thin.copy(fontWeight = FontWeight.Normal))) {
            assertEquals("$text, letter $letter, ${style.fontWeight}", 1.66, on(text, letter, style), 0.01)
        }
        assertEquals("a space is no letter", 21.0, on("I agree", 1, thin), 0.0)
    }

    /** Letters that take few columns each, far apart, and are all weak, some more than others: the text fails. */
    @Test
    @Config(qualifiers = "w411dp-h891dp-160dpi")
    fun aThinTextThatIsWeakThroughoutFailsHoweverFarApartItsLettersAre() {
        val weak = listOf(Color(0xFF111111), Color(0xFF666666))
        val behind = mapOf(
            "a gradient" to Modifier.background(Brush.horizontalGradient(weak)),
            "a gradient, with light between the letters" to Modifier.background(Color.White).drawBehind {
                val step = size.width / 7
                for (i in 0 until 7) drawRect(if (i % 2 == 0) weak[0] else weak[1], Offset(i * step, 0f), Size(step * 0.7f, size.height))
            },
        )
        for ((name, modifier) in behind) for (spacing in listOf(0, 4, 12)) {
            val ratio = lowest { BasicText("lil ill", modifier, TextStyle(color = Color.Black, fontSize = 16.sp, fontWeight = FontWeight.Thin, letterSpacing = spacing.sp)) }
            println("izzy-ds thin: $name, $spacing sp apart: $ratio")
            assertTrue("$name, $spacing sp apart: $ratio", ratio < 4.5)
        }
    }

    // -- the names an exception may call a text by

    /** The name of each measured piece, by its words. */
    private fun names(content: @Composable () -> Unit): Map<String, TextName?> = measure(content).texts.associate { it.text.trim() to it.elementName }

    @Composable
    private fun Words(text: String, modifier: Modifier = Modifier, weak: Boolean = false) = BasicText(text, modifier, TextStyle(color = if (weak) pale else ink, fontSize = 16.sp))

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
            names { Words("here", Modifier.testTag("same")); Popup(offset = IntOffset(0, 200)) { Box(Modifier.background(Color.White)) { Words("there", Modifier.testTag("same")) } } },
        )
    }

    @Test
    fun aTextHiddenFromTheSemanticsGoesByTheElementThatShowsIt() {
        val hidden = Modifier.clearAndSetSemantics {}
        assertEquals(mapOf("label" to TextName("pay", 1, 1)), names { Box(merging("pay")) { Words("label", hidden) } })
        assertEquals(mapOf("one" to TextName("pay", 1, 2), "two" to TextName("pay", 1, 2)), names { Column(merging("pay")) { Words("one", hidden); Words("two", hidden) } })
        assertEquals(mapOf("seen" to TextName("pay", 1, 2), "hidden" to TextName("pay", 1, 2)), names { Column(merging("pay")) { Words("seen"); Words("hidden", hidden) } })
        assertEquals("one that only clears names no text", mapOf("label" to null), names { Box(Modifier.clearAndSetSemantics { testTag = "logo" }) { Words("label") } })
        assertEquals("nor does it hide the one that merges", mapOf("label" to TextName("pay", 1, 1)), names { Box(merging("pay")) { Words("label", Modifier.clearAndSetSemantics { testTag = "logo" }) } })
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

    // -- the ink of a text, and nothing else, is what is judged

    private fun laid(text: String, size: Int, draw: androidx.compose.ui.graphics.drawscope.DrawScope.(TextLayoutResult) -> Unit): @Composable () -> Unit = {
        val style = TextStyle(color = ink, fontSize = size.sp)
        val layout = rememberTextMeasurer().measure(text, style)
        BasicText(text, Modifier.drawBehind { draw(layout) }, style)
    }

    /** Dark from [from] to [to] pixels, counted from the first baseline down. */
    private fun belowBaseline(text: String, from: Float, to: Float, size: Int = 16) =
        laid(text, size) { l -> drawRect(dark, Offset(0f, l.firstBaseline + from), Size(this.size.width, to - from)) }

    private fun onlyTheInkCounts() {
        val between = laid("Free   shipping", 16) { l ->
            val left = l.getBoundingBox(4).left + 1.dp.toPx()
            drawRect(dark, Offset(left, 0f), Size(l.getBoundingBox(6).right - 1.dp.toPx() - left, this.size.height))
        }
        assertTrue("a dark feature between two words: ${lowest(between)}", lowest(between) > 15)
        val inside = laid("OOO", 48) { l -> for (i in 0..2) drawCircle(dark, 4.dp.toPx(), l.getBoundingBox(i).center.copy(y = l.firstBaseline - 17.sp.toPx())) }
        assertTrue("a dark dot within each letter: ${lowest(inside)}", lowest(inside) > 15)
        for (text in listOf("gypsy jogging", "pppp qqqq")) assertTrue("descenders on dark, $text: ${lowest(belowBaseline(text, 1f, 60f))}", lowest(belowBaseline(text, 1f, 60f)) < 4.5)
        assertTrue("the text has no descender", lowest(belowBaseline("no ink there", 2f, 60f)) > 15)
        val tops = laid("Hill, bulk", 24) { l -> drawRect(dark, Offset(0f, 0f), Size(this.size.width, l.firstBaseline - 13.5.sp.toPx())) }
        assertTrue("tops of tall letters on dark: ${lowest(tops)}", lowest(tops) < 4.5)
        assertTrue("the lower half of straight letters", lowest { Box(Modifier.drawBehind { drawRect(dark, Offset(0f, size.height * 0.6f), Size(size.width, size.height * 0.4f)) }) { BasicText("HHH nnn", style = TextStyle(color = ink, fontSize = 16.sp)) } } < 4.5)
        assertTrue("a dash on dark", lowest(laid("\u2014", 16) { drawRect(dark) }) < 4.5)
        assertTrue("one narrow letter on dark", lowest(laid("l", 16) { drawRect(dark) }) < 4.5)
    }

    @Test
    fun onlyTheInkOfATextIsJudged() = onlyTheInkCounts()

    @Test
    @Config(qualifiers = "w411dp-h891dp-160dpi")
    fun onlyTheInkOfATextIsJudgedAtLowDensity() = onlyTheInkCounts()

    /** The boxes of two lines set close overlap; each line keeps its own colours. */
    @Test
    fun linesSetCloseKeepTheirOwnColours() {
        val c = measure {
            BasicText(buildAnnotatedString { withStyle(SpanStyle(color = Color.Black)) { append("gypsy") }; append("\n"); withStyle(SpanStyle(color = Color(0xFF777777))) { append("Hidden") } }, style = TextStyle(fontSize = 24.sp, lineHeight = 20.sp))
        }
        assertEquals(mapOf("gypsy" to "#000000", "Hidden" to "#777777"), c.texts.associate { it.text.trim() to it.foreground })
    }

    // -- what the finished picture shows of a text under another window

    private val pale = Color(0xFFBBBBBB)

    /** A window over the whole screen that does not dim what is under it: Material's bottom sheet is one, and draws its scrim itself. */
    @Composable
    private fun WholeScreen(content: @Composable () -> Unit) = Dialog(onDismissRequest = {}, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = (LocalView.current.parent as DialogWindowProvider).window
        SideEffect { window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND) }
        content()
    }

    @Test
    fun aTextIsJudgedAsTheWindowsAboveItLeaveIt() {
        fun texts(content: @Composable () -> Unit) = measure(content).texts.map { it.text }
        assertEquals("covered by a dialog", listOf("in it"), texts {
            BasicText("Beneath", style = TextStyle(color = pale))
            Dialog(onDismissRequest = {}) { Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("in it", style = TextStyle(color = ink)) } }
        })
        assertEquals("beside a dialog that dims the screen", listOf("in it"), texts {
            BasicText("Beneath", style = TextStyle(color = pale))
            Dialog(onDismissRequest = {}) { Box(Modifier.background(Color.White)) { BasicText("in it", style = TextStyle(color = ink)) } }
        })
        assertEquals("covered by a popup", emptyList<String>(), texts { BasicText("Beneath", style = TextStyle(color = pale)); Popup { Box(Modifier.size(200.dp, 60.dp).background(Color.White)) } })
        assertEquals("beside a popup", listOf("Beneath"), texts { Column { BasicText("Beneath", style = TextStyle(color = pale)); Box { Popup { Box(Modifier.size(200.dp, 60.dp).background(Color.White)) } } } })
        // the weak half of it is covered
        val half = one { Box(part(0.5f, 1f)) { BasicText(words, style = TextStyle(color = ink, fontSize = 16.sp)); Box(Modifier.matchParentSize().padding(start = 60.dp)) { Popup { Box(Modifier.size(300.dp, 60.dp).background(Color.White)) } } } }
        assertTrue("only what is seen of it counts: ${half.ratio}", half.ratio > 15)
        // black on white under a veil of half white is #7f7f7f on white
        assertEquals(3.95, one { BasicText("Beneath", style = TextStyle(color = Color.Black)); Popup { Box(Modifier.size(200.dp, 60.dp).background(Color.White.copy(alpha = 0.5f))) } }.ratio, 0.1)
        val scrim = Color.Black.copy(alpha = 0.32f)
        val under = measure { BasicText("Beneath", style = TextStyle(color = pale)); WholeScreen { Box(Modifier.fillMaxSize().background(scrim)) } }
        assertEquals("under a scrim the window draws itself", emptyList<MeasuredText>() to 1, under.texts to under.behindDim)
        val band = measure { BasicText("Beneath", style = TextStyle(color = Color.Black)); WholeScreen { Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.White.copy(alpha = 0.5f), size = Size(size.width, 60.dp.toPx())) }) } }
        assertEquals("a band over the text alone is as good a scrim", emptyList<MeasuredText>() to 1, band.texts to band.behindDim)
    }

    /** The window of the Dialog this is in, with [on] set and [off] cleared of its flags. */
    @Composable
    private fun Flags(on: Int = 0, off: Int = 0) {
        val window = (LocalView.current.parent as DialogWindowProvider).window
        SideEffect { window.setFlags(on, on or off) }
    }

    /** Only a window that takes the input meant for the screen leaves nothing to use under it: another one's paint, or the dim behind it, is a colour over text people still use. */
    @Test
    fun aWindowThatLetsTheScreenBeUsedDimsNothing() {
        val whole = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
        fun under(above: @Composable () -> Unit) = measure { Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("Beneath", style = TextStyle(color = Color(0xFF777777), fontSize = 16.sp)) }; above() }.let { c -> c.texts.map { it.text } to c.behindDim }
        val judged = listOf("Beneath") to 0
        val inert = emptyList<String>() to 1
        val tint = Color(0xFF3355FF).copy(alpha = 0.1f)
        val untouchable = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE
        assertEquals("a tint nobody can touch", judged, under { Dialog({}, whole) { Flags(untouchable, LayoutParams.FLAG_DIM_BEHIND); Box(Modifier.fillMaxSize().background(tint)) } })
        assertEquals("the same as a popup", judged, under { Popup(properties = PopupProperties(flags = untouchable)) { Box(Modifier.fillMaxSize().background(tint)) } })
        assertEquals("a dim behind a window nobody can touch", judged, under { Dialog({}) { Flags(untouchable); Box(Modifier.size(80.dp).background(Color.White)) } })
        assertEquals("a dim beside a small window that lets the touches around it through", judged, under { Dialog({}) { Flags(LayoutParams.FLAG_NOT_TOUCH_MODAL); Box(Modifier.size(80.dp).background(Color.White)) } })
        assertEquals("a dialog", inert, under { Dialog({}) { Box(Modifier.size(80.dp).background(Color.White)) } })
        assertEquals("a window over the whole screen that takes the touches", inert, under { Dialog({}, whole) { Flags(LayoutParams.FLAG_NOT_TOUCH_MODAL, LayoutParams.FLAG_DIM_BEHIND); Box(Modifier.fillMaxSize().background(tint)) } })
        assertEquals("a popup over the whole screen, which leaves it the keys", judged, under { Popup(offset = with(LocalDensity.current) { IntOffset(-8.dp.roundToPx(), -8.dp.roundToPx()) }) { Box(Modifier.fillMaxSize().background(tint)) } })
        fun dimmedBy(amount: Float) = under { Dialog({}) { val window = (LocalView.current.parent as DialogWindowProvider).window; SideEffect { window.setDimAmount(amount) }; Box(Modifier.size(80.dp).background(Color.White)) } }
        assertEquals("a dim at the start of its animation, too faint to paint", judged, dimmedBy(0.003f))
        assertEquals("the faintest that paints", inert, dimmedBy(0.004f))
        // the text is judged in the colours the dim leaves: black of 0.6 over #777777 on white
        val dimmed = measure { Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("Beneath", style = TextStyle(color = Color(0xFF777777))) }; Dialog({}) { Flags(untouchable); Box(Modifier.size(80.dp).background(Color.White)) } }.texts.single()
        assertEquals("#303030" to "#666666", dimmed.foreground to dimmed.background)
    }

    /** The window of the Dialog this is in, over [part] of the screen from the edge [at] on, and only what is within it takes the touches. */
    @Composable
    private fun Panel(part: Float, at: Int, tint: Color = Color(0x1A3355FF), region: android.graphics.Region? = null, content: @Composable () -> Unit = {}) = Dialog({}, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val view = LocalView.current
        val window = (view.parent as DialogWindowProvider).window
        SideEffect { window.setFlags(LayoutParams.FLAG_NOT_TOUCH_MODAL, LayoutParams.FLAG_NOT_TOUCH_MODAL or LayoutParams.FLAG_DIM_BEHIND); window.setGravity(at) }
        if (region != null) LaunchedEffect(Unit) { view.rootSurfaceControl!!.setTouchableRegion(region) }
        Box(Modifier.fillMaxWidth().height((891 * part).dp).background(tint)) { content() }
    }

    /**
     * A text is left out only where a window both takes the input at its place, the touches there and the keys, and lies over it
     * with its paint: then its colours are no longer its own, and nobody can use it. One of the two alone leaves it judged.
     */
    @Test
    fun aTextIsLeftOutWhereAWindowTakesItsInputAndItsColours() {
        val style = TextStyle(color = Color(0xFF777777), fontSize = 16.sp)
        fun over(above: @Composable () -> Unit) = measure {
            Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("Top", style = style); BasicText("Middle", Modifier.align(Alignment.Center), style); BasicText("Bottom", Modifier.align(Alignment.BottomStart), style) }
            above()
        }.let { c -> c.texts.map { it.text } to c.behindDim }
        val all = listOf("Top", "Middle", "Bottom") to 0
        val none = emptyList<String>() to 3
        assertEquals("a popup that does not take the keys", all, over { Popup { Box(Modifier.fillMaxSize().background(Color(0x1A3355FF))) } })
        assertEquals("one that does", none, over { Popup(properties = PopupProperties(focusable = true)) { Box(Modifier.fillMaxSize().background(Color(0x1A3355FF))) } })
        assertEquals("a menu beside the texts", all, over { Popup(offset = IntOffset(0, 300), properties = PopupProperties(focusable = true)) { Box(Modifier.size(80.dp).background(Color.White)) } })
        assertEquals("a sheet's scrim with a hole over a text", listOf("Top") to 2, over { WholeScreen { Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.Black.copy(alpha = 0.3f), Offset(0f, 100.dp.toPx())) }) } })
        assertEquals("a panel over all but a strip", listOf("Top") to 2, over { Panel(0.9f, android.view.Gravity.BOTTOM) })
        assertEquals("two panels that leave nothing between them", none, over { Panel(0.6f, android.view.Gravity.BOTTOM); Panel(0.5f, android.view.Gravity.TOP) })
        assertEquals("two panels with a strip between them", listOf("Middle") to 2, over { Panel(0.4f, android.view.Gravity.BOTTOM); Panel(0.4f, android.view.Gravity.TOP) })
        val split = measure { Box { Words("Half of it in the hole"); WholeScreen { Box(Modifier.fillMaxSize().drawBehind { drawRect(Color.White.copy(alpha = 0.9f), Offset(60.dp.toPx(), 0f)) }) } } }
        assertTrue("only the letters in the hole are judged: $split", split.texts.single().ratio > 15 && split.behindDim == 0)
        val toolbar = android.graphics.Region(0, 0, 10_000, 200)
        assertEquals("a panel that takes the touches of its toolbar only", listOf("Middle", "Bottom") to 1, over { Panel(1f, android.view.Gravity.TOP, region = toolbar) })
        assertEquals("the same where it is touch modal", listOf("Middle", "Bottom") to 1, over {
            WholeScreen { val view = LocalView.current; LaunchedEffect(Unit) { view.rootSurfaceControl!!.setTouchableRegion(toolbar) }; Box(Modifier.fillMaxSize().background(Color(0x1A3355FF))) }
        })
    }

    /** Letters in the colour of the page change no pixel, and a window lies over them, or leaves them bare, like any others. */
    @Test
    fun lettersThatChangeNoPixelAreAskedForTheirPlaceToo() {
        fun under(scrim: Modifier) = measure {
            Box(Modifier.drawBehind { drawRect(Color.Black, size = Size(60.dp.toPx(), size.height)) }) { BasicText("White on black, then on white", style = TextStyle(color = Color.White, fontSize = 16.sp)) }
            WholeScreen { Box(Modifier.fillMaxSize().then(scrim)) }
        }
        val shade = Color.Black.copy(alpha = 0.3f)
        val hole = under(Modifier.drawBehind { drawRect(shade, size = Size(68.dp.toPx(), size.height)) })
        assertTrue("the weak end is in the scrim's hole: $hole", hole.behindDim == 0 && hole.texts.single().ratio < 1.5)
        assertEquals("under the whole scrim", 0 to 1, under(Modifier.background(shade)).let { it.texts.size to it.behindDim })
        val white = measure { BasicText("White on white", style = TextStyle(color = Color.White, fontSize = 16.sp)); Dialog({}) { Box(Modifier.size(80.dp).background(Color.White)) } }
        assertEquals("a text that changes nothing at all, behind a dialog", 0 to 1, white.texts.size to white.behindDim)
    }

    /** The alpha of a window's own layout params: an opaque panel in it is a veil. */
    @Test
    fun aWindowsOwnAlphaLetsTheTextUnderItThrough() {
        val c = measure {
            Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("Beneath", style = TextStyle(color = Color(0xFF777777), fontSize = 16.sp)) }
            Dialog({}, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
                val window = (LocalView.current.parent as DialogWindowProvider).window
                val still = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE
                SideEffect { window.setFlags(still, still or LayoutParams.FLAG_DIM_BEHIND); window.attributes = window.attributes.also { it.alpha = 0.25f } }
                Box(Modifier.fillMaxSize().background(Color.White)) { BasicText("In it", Modifier.align(Alignment.Center), TextStyle(color = Color.Black, fontSize = 16.sp)) }
            }
        }
        assertEquals("$c", listOf("Beneath", "In it"), c.texts.map { it.text })
        // #777777 under a quarter of white is #999999, and black at a quarter over white #bfbfbf
        assertEquals(2.85, c.texts[0].ratio, 0.05)
        assertEquals(1.84, c.texts[1].ratio, 0.05)
    }

    /** What draws over a text through a layer or a mask covers of it only what it shows. */
    @Test
    fun aCopyInALayerOwnsOnlyWhatItShows() {
        fun copy(layer: Modifier, colour: Color = ink) = measure {
            Box {
                Words("Same letters", weak = true)
                Box(Modifier.offset { IntOffset(1, 0) }.then(layer).semantics { disabled() }) { BasicText("Same letters", style = TextStyle(color = colour, fontSize = 16.sp, drawStyle = Stroke(4f))) }
            }
        }.let { c -> c.texts.map { Triple(it.text, it.inactive, it.foreground) } to c.notVerified.map { it.text to it.reason } }
        fun layer(paint: android.graphics.Paint) = Modifier.drawWithContent { drawContext.canvas.nativeCanvas.let { it.saveLayer(null, paint); drawContent(); it.restore() } }
        val label = listOf(Triple("Same letters", false, "#bbbbbb")) to emptyList<Pair<String, String>>()
        fun seen(c: Pair<List<Triple<String, Boolean, String>>, List<Pair<String, String>>>) = c.first to c.second.filter { it.second != "unseen" } // the copy, which draws nothing then
        assertEquals("a layer nobody sees", label, seen(copy(layer(android.graphics.Paint().apply { alpha = 0 }))))
        assertEquals("a layer that is wiped", label, seen(copy(Modifier.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent { drawContent(); drawRect(Color.Black, blendMode = BlendMode.Clear) })))
        assertEquals("letters nobody sees", label, seen(copy(Modifier, Color(0x00222222))))
        val both = emptyList<Triple<String, Boolean, String>>() to listOf("Same letters" to "layered", "Same letters" to "layered")
        assertEquals("a layer that lets the label through", both, copy(Modifier.alpha(0.3f)))
        assertEquals("letters that let it through", both, copy(Modifier, ink.copy(alpha = 0.3f)))
        val thin = measure { Box { BasicText("l", style = TextStyle(color = pale, fontSize = 8.sp)); Box(Modifier.offset { IntOffset(1, 0) }.alpha(0.3f).semantics { disabled() }) { BasicText("l", style = TextStyle(color = ink, fontSize = 8.sp)) } } }
        assertEquals("a letter two pixels wide", listOf("layered", "layered"), thin.notVerified.map { it.reason })
        assertEquals("a faded text of two lines has its own pixels", 2 to 0, measure { Words("one two three four", Modifier.width(80.dp).alpha(0.6f)) }.let { it.texts.size to it.notVerified.size })
    }

    /** A list whose rows give way to others: the rows that go are drawn in layers nobody sees, more of them than are drawn alone. */
    @Test
    fun rowsInLayersNobodySeesLeaveTheOthersMeasured() {
        fun rows(goes: View.(Canvas, String) -> Unit) = measure {
            Column(Modifier.background(Color.White)) {
                repeat(26) { i -> DrawnView(Modifier.size(150.dp, 30.dp)) { c -> c.drawText("Row $i comes", 5f, 50f, paint()); goes(c, "Row $i goes") } }
            }
        }.let { c -> c.texts.size to c.notVerified.count { it.reason == "layered" } }
        assertEquals("in a layer of alpha 0", 26 to 0, rows { c, words -> c.saveLayerAlpha(null, 0); c.drawText(words, 5f, 50f, paint()); c.restore() })
        assertEquals("in a colour of alpha 0", 26 to 0, rows { c, words -> c.drawText(words, 5f, 50f, paint().apply { alpha = 0 }) })
        assertEquals("rows that show are too many to look at one by one", 0 to 52, rows { c, words -> c.saveLayerAlpha(null, 128); c.drawText(words, 5f, 50f, paint()); c.restore() })
    }

    /** A shader can clip to a part of each pixel, which no map of whole pixels holds. */
    @Test
    fun aTextUnderAShadersClipIsNotVerified() {
        fun masked(under: Boolean, page: Int = android.graphics.Color.WHITE, colour: Int = 0xFFBBBBBB.toInt()) = measure {
            DrawnView { c ->
                c.drawRect(0f, 0f, 200f, 110f, android.graphics.Paint().apply { color = page })
                if (under) c.drawText("Label", 5f, 50f, paint())
                c.save()
                c.clipShader(android.graphics.LinearGradient(0f, 0f, 400f, 0f, 0x40000000, 0xBF000000.toInt(), android.graphics.Shader.TileMode.CLAMP))
                c.drawText("Label", 5f, 50f, paint().apply { color = colour })
                c.restore()
                c.drawText("After", 280f, 50f, paint())
            }
        }.let { c -> c.texts.map { it.text } to c.notVerified.map { it.text to it.reason } }
        assertEquals(listOf("After") to listOf("Label" to "masked"), masked(false))
        assertEquals("in the colour of the page, which changes no pixel", listOf("After") to listOf("Label" to "masked"), masked(false, android.graphics.Color.BLACK, android.graphics.Color.BLACK))
        assertEquals("nor is the one it lies over", listOf("After") to listOf("Label" to "layered", "Label" to "masked"), masked(true))
    }

    /** Only a copy that borders most of the letters is their outline: these stand beside them, and lend them nothing. */
    @Test
    fun aCopyThatDoesNotBorderTheLettersIsNoOutline() {
        val weak = Color(0xFFCCCCCC)
        fun pair(copy: String, x: Int, y: Int, text: String, style: TextStyle = TextStyle(fontSize = 16.sp)) = measure {
            Box(Modifier.padding(20.dp)) { BasicText(copy, Modifier.offset { IntOffset(x, y) }, style.copy(color = Color.Black)); BasicText(text, style = style.copy(color = weak)) }
        }.texts.single { it.foreground == "#cccccc" }.let { it.outlinedRatio to (it.ratio < 2) }
        val alone = null to true
        for (size in listOf(16, 40)) for (x in listOf(6, 9, 12)) assertEquals("an I that slides past, $size sp, $x px", alone, pair("I", x, 0, "I", TextStyle(fontSize = size.sp)))
        assertEquals("a hard shadow", alone, pair("Lock up", 3, 3, "Lock up"))
        assertEquals("a longer text around it", alone, pair("Lock up", 0, 0, "Lock", TextStyle(fontSize = 16.sp, drawStyle = Stroke(6f))).let { it.first to true })
        assertEquals("a short word twice in a row", listOf(null, null), measure { Row { Words("OK", weak = true); Words("OK") } }.texts.map { it.outlinedRatio })
        val made = measure {
            Box(Modifier.padding(20.dp)) {
                for (dx in listOf(-3, 0, 3)) for (dy in listOf(-3, 0, 3)) if (dx != 0 || dy != 0) BasicText("Lock up", Modifier.offset { IntOffset(dx, dy) }, TextStyle(fontSize = 16.sp, color = Color.Black))
                BasicText("Lock up", style = TextStyle(fontSize = 16.sp, color = Color.White))
            }
        }.texts.single { it.foreground == "#ffffff" }
        assertTrue("an outline made of eight copies: ${made.outlinedRatio}", made.outlinedRatio!! > 7)
        val dark = measure { Box(Modifier.background(Color.Black).padding(8.dp)) { for ((colour, wide) in listOf(Color.Black to Stroke(6f), Color.White to null)) BasicText("Lock up", style = TextStyle(color = colour, fontSize = 16.sp, drawStyle = wide)) } }
        assertTrue("an outline that can't be told from the page is no weak text: $dark", dark.texts.all { (it.outlinedRatio ?: it.ratio) > 7 })
    }

    /** An outline is drawn of the very same text; and one that is thinner than the pixels can show is not told from the letters. */
    @Test
    @Config(qualifiers = "w411dp-h891dp-160dpi")
    fun anOutlineTooThinToSeeLeavesTheLettersNotVerified() {
        fun drawn(vararg looks: Pair<Int, Float?>, size: Float = 16f, words: List<String> = listOf("Lock up", "Lock up")) = measure {
            DrawnView { c ->
                looks.forEachIndexed { i, (colour, wide) ->
                    c.drawText(words[i], 5f, 30f, paint(size).apply { color = colour; if (wide != null) { style = android.graphics.Paint.Style.STROKE; strokeWidth = wide }; if (words[i] == "A B") wordSpacing = -measureText(" ") })
                }
            }
        }
        val black = 0xFF000000.toInt() // the page is white, and so are the letters
        val white = 0xFFFFFFFF.toInt()
        val wrong = mutableListOf<String>()
        for (size in listOf(11f, 16f, 28f)) for (wide in listOf(0f, 0.25f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f, 3f)) for (last in listOf("letters", "outline")) {
            val c = if (last == "letters") drawn(black to wide, white to null, size = size) else drawn(white to null, black to wide, size = size)
            val letters = c.texts.filter { it.foreground == "#ffffff" }
            println("izzy-ds thin outline: $size px, $wide px wide, the $last last: ${c.texts.map { Triple(it.foreground, it.ratio, it.outlinedRatio) }} ${c.notVerified.map { it.reason }}")
            if (letters.any { (it.outlinedRatio ?: it.ratio) < 4.5 } || letters.isEmpty() && c.notVerified.none { it.reason == "outline-thin" }) wrong += "$size px, $wide px wide, the $last last: $c"
        }
        assertEquals("letters people read by their outline", emptyList<String>(), wrong)
        val other = drawn(black to 4f, white to null, words = listOf("A B", "AB")).texts.single { it.foreground == "#ffffff" }
        assertEquals("another text around them", null to true, other.outlinedRatio to (other.ratio < 1.5))
    }

    /** Where a later window paints over a part of the outline, nobody can tell what is left of it: it lends the letters nothing, and they are not verified. */
    @Test
    fun aWindowOverTheOutlineLeavesTheLettersNotVerified() {
        fun drawn(above: (android.graphics.Path) -> Unit = {}, there: Boolean = true) = measure {
            Box {
                DrawnView { c ->
                    c.drawText("Lock", 10f, 60f, paint(60f).apply { color = android.graphics.Color.BLACK; style = android.graphics.Paint.Style.STROKE; strokeWidth = 8f })
                    c.drawText("Lock", 10f, 60f, paint(60f).apply { color = android.graphics.Color.WHITE })
                }
                if (there) Popup(properties = PopupProperties(flags = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE)) {
                    DrawnView { c ->
                        val hole = android.graphics.Path().also { paint(60f).getTextPath("Lock", 0, 4, 10f, 60f, it) }
                        above(hole)
                        c.clipOutPath(hole)
                        c.drawColor(android.graphics.Color.WHITE)
                    }
                }
            }
        }
        fun TextContrast.letters() = texts.filter { it.foreground == "#ffffff" }
        val covered = listOf<Any>() to true
        fun seen(c: TextContrast) = c.letters() to ("Lock" to "outline-covered" in c.notVerified.map { it.text to it.reason })
        assertTrue("without the window", drawn(there = false).letters().single().outlinedRatio!! > 7)
        assertTrue("a window that leaves the outline bare", drawn({ it.addRect(0f, 0f, 1_000f, 1_000f, android.graphics.Path.Direction.CW) }).letters().single().outlinedRatio!! > 7)
        assertEquals("all of the outline", covered, seen(drawn()))
        assertEquals("a part of it", covered, seen(drawn({ it.addRect(0f, 0f, 60f, 1_000f, android.graphics.Path.Direction.CW) })))
    }

    // -- which element a text belongs to

    @Test
    fun aClippedTextKeepsItsOwner() {
        val clipped: @Composable () -> Unit = {
            Box(Modifier.width(24.dp).horizontalScroll(rememberScrollState())) { Box(merging("off").semantics { disabled() }) { BasicText("A long label of a button", style = TextStyle(color = pale)) } }
        }
        assertEquals(true to TextName("off", 1, 1), one(clipped).let { it.inactive to it.elementName })
    }

    @Test
    fun aTextNoElementSaysTakesNoStateAndNoNameOfAnother() {
        val c = measure {
            Box {
                Box(merging("off").size(200.dp, 40.dp).semantics { disabled() })
                val m = rememberTextMeasurer()
                Box(Modifier.size(150.dp, 40.dp).drawBehind { drawText(m, "Over it", style = TextStyle(color = pale)) })
            }
        }
        assertEquals(emptyList<MeasuredText>() to listOf("Over it" to "owner"), c.texts to c.notVerified.map { it.text to it.reason })
        val beside = measure {
            Box {
                Box(merging("row").size(200.dp, 40.dp))
                val m = rememberTextMeasurer()
                Box(Modifier.size(150.dp, 40.dp).drawBehind { drawText(m, "Over it", style = TextStyle(color = pale)) })
            }
        }
        assertEquals(listOf(false to null), beside.texts.map { it.inactive to it.elementName })
    }

    @Test
    fun twoTextsOfTheSameWordsKeepTheirOwnState() {
        val c = measure {
            Box {
                Box(Modifier.semantics { disabled() }) { BasicText("Same", style = TextStyle(color = pale)) }
                BasicText("Same", Modifier.padding(start = 12.dp, top = 6.dp), TextStyle(color = ink))
            }
        }
        assertEquals(setOf(true to "#bbbbbb", false to "#222222"), c.texts.map { it.inactive to it.foreground }.toSet())
    }

    /** A label that draws a disabled copy over itself, a little bolder and cut to a sliver: the copy has only the letters its clip leaves it. */
    @Test
    fun aClippedCopyTakesNoLettersOfTheTextUnderIt() {
        fun active(cut: Modifier) = measure {
            Box {
                Words("Same letters", weak = true)
                Box(Modifier.offset { IntOffset(1, 0) }.then(cut).semantics { disabled() }) { BasicText("Same letters", style = TextStyle(color = ink, fontSize = 16.sp, drawStyle = Stroke(4f))) }
            }
        }.texts.filter { !it.inactive }.map { it.text to it.foreground }
        val weak = listOf("Same letters" to "#bbbbbb")
        assertEquals("by a rectangle", weak, active(Modifier.drawWithContent { clipRect(right = 8.dp.toPx()) { this@drawWithContent.drawContent() } }))
        assertEquals("by what lies outside of one", weak, active(Modifier.drawWithContent { clipRect(left = 8.dp.toPx(), clipOp = ClipOp.Difference) { this@drawWithContent.drawContent() } }))
        assertEquals("by a shape", weak, active(Modifier.drawWithContent { clipPath(Path().apply { addOval(Rect(0f, 0f, 8.dp.toPx(), size.height)) }) { this@drawWithContent.drawContent() } }))
        assertEquals("by its box", weak, active(Modifier.width(8.dp).clipToBounds().wrapContentWidth(Alignment.Start, unbounded = true)))
        // a clip is over where it was closed: the next text is whole
        assertEquals("a copy that is not clipped is what people see", emptyList<Pair<String, String>>(), active(Modifier.drawWithContent { clipRect(right = 8.dp.toPx()) { drawRect(Color.Transparent) }; drawContent() }))
    }

    /**
     * Letters and their outline, drawn as two texts: neither says alone whether people can read them. What the letters have
     * with the copy around them is told beside their own ratio, and only where it is more.
     */
    @Test
    fun aTextSaysWhatACopyOfItsWordsAroundItAdds() {
        fun drawn(vararg layers: Pair<Color, Float?>, size: Int = 16, weight: FontWeight = FontWeight.Normal, off: Int = 0, cut: Modifier = Modifier) = measure {
            Box {
                layers.forEachIndexed { i, (colour, wide) ->
                    BasicText("Lock up", (if (i == 0) Modifier else Modifier.offset { IntOffset(off, off) }.then(cut)), TextStyle(color = colour, fontSize = size.sp, fontWeight = weight, drawStyle = wide?.let { Stroke(with(LocalDensity.current) { it.dp.toPx() }) }))
                }
            }
        }.texts.associate { it.foreground to it }
        val white = "#ffffff"
        val grey = Color(0xFF999999)
        for ((size, weight) in listOf(12 to FontWeight.Normal, 16 to FontWeight.Normal, 16 to FontWeight.Black, 40 to FontWeight.Black)) {
            val fillLast = drawn(Color.Black to 2f, Color.White to null, size = size, weight = weight).getValue(white)
            assertEquals("white on white alone, $size $weight", 1.0, fillLast.ratio, 0.0)
            assertTrue("black around it, $size $weight: ${fillLast.outlinedRatio}", fillLast.outlinedRatio!! > 7)
        }
        assertTrue("the outline over the letters", drawn(Color.White to null, Color.Black to 1f, size = 28, weight = FontWeight.Black).getValue(white).outlinedRatio!! > 7)
        assertEquals("a copy beside them, as a hard shadow", null, drawn(Color.Black to null, Color.White to null, off = -3).getValue(white).outlinedRatio)
        assertEquals("the outline itself", null, drawn(Color.Black to 2f, Color.White to null).getValue("#000000").outlinedRatio)
        assertEquals("a bolder drawing in the same colour", listOf(null), drawn(grey to 1f, grey to null).values.map { it.outlinedRatio })
        assertTrue("an outline as weak as the letters", drawn(Color(0xFFDDDDDD) to 2f, Color.White to null).getValue(white).outlinedRatio!! < 1.5)
        val sliver = Modifier.drawWithContent { clipRect(right = 6.dp.toPx()) { this@drawWithContent.drawContent() } }
        assertTrue("a sliver of a copy leaves the other letters weak", drawn(grey to null, Color.Black to 2f, cut = sliver).getValue("#999999").let { (it.outlinedRatio ?: it.ratio) < 4.5 })
        assertEquals("other words beside it", listOf(null, null), measure { BasicText(buildAnnotatedString { withStyle(SpanStyle(color = grey)) { append("weak") }; append("strong") }) }.texts.map { it.outlinedRatio })
    }

    @Test
    fun theWeightIsThatOfTheRunsOwnRange() {
        val c = measure {
            BasicText(buildAnnotatedString { append("Free shipping \u00b7 "); withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color(0xFF888888))) { append("Free") }; append(" returns") }, style = TextStyle(fontSize = 20.sp))
        }
        assertEquals(listOf(true to true), c.texts.filter { it.text == "Free" }.map { it.bold to it.weightKnown })
    }

    /** What Android's pseudo-locale ar-XB makes of two words: marks without a width around each of them. */
    @Test
    fun aTextBetweenBidiMarksKeepsItsOwner() {
        val marked = "\u200F\u202EView\u202C\u200F \u200F\u202Edetails\u202C\u200F"
        for (direction in LayoutDirection.entries) {
            val c = measure { CompositionLocalProvider(LocalLayoutDirection provides direction) { BasicText(marked, style = TextStyle(color = ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)) } }
            assertEquals("$direction", setOf(true to true), c.texts.map { it.bold to it.weightKnown }.toSet())
            assertEquals("$direction", listOf(1 to 1), c.elements.map { it.count to it.measured })
        }
    }

    @Test
    fun theSizeKeepsItsPrecision() {
        assertEquals(23.996, one { BasicText("Near", style = TextStyle(fontSize = 23.996.sp)) }.sizeSp, 0.0005)
        assertEquals(24.0, one { BasicText("At", style = TextStyle(fontSize = 24.sp)) }.sizeSp, 0.0)
        assertEquals(18.5, one { BasicText("AT", Modifier.clearAndSetSemantics { }, TextStyle(fontSize = 18.5.sp)) }.sizeSp, 0.0)
    }

    // -- drawing that the canvas only passes on

    private fun View.paint(size: Float = 40f) = android.graphics.Paint().apply { color = 0xFFBBBBBB.toInt(); textSize = size }

    private class Drawn(context: android.content.Context, val how: View.(Canvas) -> Unit) : View(context) {
        override fun onDraw(canvas: Canvas) = how(canvas)
    }

    @Composable
    private fun DrawnView(modifier: Modifier = Modifier.size(150.dp, 40.dp), how: View.(Canvas) -> Unit) = AndroidView({ Drawn(it, how) }, modifier)

    /** test input: the text is weak, so a result without a gap would be a wrong pass. */
    @Test
    fun textTheCanvasOnlyPassesOnIsAGap() {
        fun recorded(v: View) = android.graphics.Picture().also { p -> p.beginRecording(400, 100).drawText("Recorded", 5f, 50f, v.paint()); p.endRecording() }
        val gaps = linkedMapOf<String, @Composable () -> Unit>(
            "Canvas.drawPicture" to { DrawnView { it.drawPicture(recorded(this)) } },
            "Canvas.drawPicture into a rectangle" to { DrawnView { it.drawPicture(recorded(this), RectF(0f, 0f, 400f, 100f)) } },
            "Picture.draw" to { DrawnView { recorded(this).draw(it) } },
            "beside measured text" to { Column { Words("Beside"); DrawnView { recorded(this).draw(it) } } },
        )
        for ((name, content) in gaps) assertEquals(name, listOf("" to "recording"), measure(content).notVerified.map { it.text to it.reason })
        assertEquals(
            "a measured text", listOf("" to "glyphs"),
            measure { DrawnView { val t = "Measured".toCharArray(); it.drawTextRun(android.graphics.text.MeasuredText.Builder(t).appendStyleRun(paint(), t.size, false).build(), 0, t.size, 0, t.size, 5f, 50f, false, paint()) } }.notVerified.map { it.text to it.reason },
        )
        assertEquals("a vector is no recording", emptyList<Any>(), measure { DrawnView { v -> context.getDrawable(android.R.drawable.ic_menu_search)!!.also { it.setBounds(0, 0, 50, 50) }.draw(v) } }.notVerified)
    }

    /** A View with a layer of its own is drawn into a bitmap first, by another canvas. */
    @Test
    fun textInAViewWithItsOwnLayerIsAGap() {
        val c = measure { AndroidView({ TextView(it).apply { text = "Layered"; setTextColor(0xFFBBBBBB.toInt()); setLayerType(View.LAYER_TYPE_SOFTWARE, null) } }) }
        assertEquals(emptyList<MeasuredText>() to listOf("" to "own-layer", "Layered" to "unseen"), c.texts to c.notVerified.map { it.text to it.reason })
    }

    /** The platform's own text calls the canvas a second time for a text that is being edited. */
    @Test
    fun aTextThatDrawsItselfIsMeasuredOnce() {
        assertEquals("Built", one { DrawnView { it.drawText(android.text.SpannableStringBuilder("Built"), 0, 5, 5f, 50f, paint()) } }.text)
        assertEquals(listOf("A", "b"), measure { @Suppress("DEPRECATION") DrawnView { it.drawPosText("Ab", floatArrayOf(5f, 50f, 60f, 50f), paint()) } }.texts.map { it.text })
    }

    // -- the texts the elements say, for ATF's estimate

    private fun elements(content: @Composable () -> Unit) = measure(content).elements.map { Triple(it.text, it.count, it.measured) }

    @Test
    fun theElementsSayWhichOfTheirTextsWereMeasuredWhole() {
        assertEquals(listOf(Triple("Filters", 1, 1)), elements { Words("Filters") })
        assertEquals("one of two is covered", listOf(Triple("Filters", 2, 1)), elements { Column { Words("Filters"); Box { Words("Filters"); Box(Modifier.matchParentSize().background(Color.White)) } } })
        assertEquals("a part has a shadow", listOf(Triple("Two parts", 1, 0)), elements { BasicText(buildAnnotatedString { append("Two "); withStyle(SpanStyle(shadow = Shadow(Color.Black, Offset(1f, 1f), 2f))) { append("parts") } }, style = TextStyle(color = ink)) })
        assertEquals("an inactive text is not judged", listOf(Triple("Off", 1, 0)), elements { Box(Modifier.semantics { disabled() }) { Words("Off") } })
        assertEquals("all its lines", listOf(Triple("one two three four five six", 1, 1)), elements { Words("one two three four five six", Modifier.width(80.dp)) })
        assertEquals("an emoji, which is not judged, beside measured letters", listOf(Triple("Hi \uD83C\uDF89", 1, 0)), elements { Words("Hi \uD83C\uDF89") })
        assertEquals("not a text the tree does not hold", emptyList<Any>(), elements { Words("hidden", Modifier.clearAndSetSemantics {}) })
        val upper = Modifier.clearAndSetSemantics { text = AnnotatedString("Book a call") } // a label drawn in capitals says its words as they are written
        assertEquals("a text its element says itself", listOf(Triple("Book a call", 1, 1)), elements { Words("BOOK A CALL", upper) })
        assertEquals("in two lines", listOf(Triple("Book a call", 1, 1)), elements { Words("BOOK A CALL", upper.width(70.dp)) })
        assertEquals("other words are not its own", listOf(Triple("Book a call", 1, 0)), elements { Words("X", upper) })
        assertEquals("cut to one more than the longest", listOf(201), elements { Words("a ".repeat(150)) }.map { it.first.length })
    }

    /** What the kit saw only a part of says nothing of the rest, which another screen may show. */
    @Test
    fun aTextSeenInPartIsNotMeasuredWhole() {
        val label = "Dark here, and weak where it is cut"
        val cut = Modifier.width(60.dp).clipToBounds().wrapContentWidth(Alignment.Start, unbounded = true)
        fun seen(content: @Composable () -> Unit) = measure(content).let { c -> c.texts.size to c.elements.map { it.count to it.measured } }
        val part = 1 to listOf(1 to 0)
        assertEquals("cut by a clip", part, seen { Words(label, cut) })
        assertEquals("cut by a shape", part, seen { Words("Label", Modifier.drawWithContent { clipPath(Path().apply { addOval(Rect(0f, 0f, 20.dp.toPx(), size.height)) }) { this@drawWithContent.drawContent() } }) })
        assertEquals("cut by the ellipsis", part, seen { BasicText(label, Modifier.width(80.dp), TextStyle(color = ink, fontSize = 16.sp), overflow = TextOverflow.Ellipsis, maxLines = 1) })
        assertEquals("a line below the edge", part, seen { Box(Modifier.size(80.dp, 20.dp).clipToBounds()) { Words("one two three four", Modifier.wrapContentHeight(Alignment.Top, unbounded = true)) } }.let { minOf(1, it.first) to it.second })
        assertEquals("half under a box", part, seen { Box { Words(label); Box(Modifier.matchParentSize().padding(start = 60.dp).background(Color.White)) } })
        assertEquals("its end under another text's letters", 2 to listOf(1 to 0, 1 to 1), seen { Box { Words(label); Words("\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588", Modifier.padding(start = 60.dp)) } })
        assertEquals("half under a window", part, seen { Box { Words(label); Box(Modifier.padding(start = 60.dp)) { Popup { Box(Modifier.size(300.dp, 60.dp).background(Color.White)) } } } })
        assertEquals("whole beside a menu, which takes its input and paints nothing over it", 1 to listOf(1 to 1), seen { Words(label); Popup(offset = IntOffset(0, 300), properties = PopupProperties(focusable = true)) { Box(Modifier.size(80.dp).background(Color.White)) } })
        assertEquals("the outline's lowest ratio is told of the element that has it", listOf("Plain" to null, "Lock up" to 1.0), measure {
            Column {
                Words("Plain")
                val m = List(2) { rememberTextMeasurer() } // one gives the first drawing's colour again
                Box(Modifier.clearAndSetSemantics { text = AnnotatedString("Lock up") }.size(150.dp, 40.dp).drawBehind {
                    for ((i, look) in listOf(Color.Black to Stroke(6f), Color.White to null).withIndex()) look.let { (colour, wide) -> drawText(m[i], "LOCK UP", style = TextStyle(color = colour, fontSize = 16.sp, drawStyle = wide)) }
                })
            }
        }.elements.map { it.text to it.outlined })
        assertEquals("whole in a card with round corners", 1 to listOf(1 to 1), seen { Box(Modifier.clip(RoundedCornerShape(12.dp)).background(Color.White).padding(8.dp)) { Words(label) } })
    }

    @Test
    fun atfsContrastResultHasTheTextOfItsElement() {
        measure { Column { Words("Alone"); Box(merging("pay").semantics { role = Role.Button }) { Words("Pay now") } } }
        val results = compose.runOnUiThread<List<AtfResult>> { runJvmAtfInWindows(compose.activity.window.decorView) { WindowInspector.getGlobalWindowViews() }.results }
        assertEquals(setOf("Alone", "Pay now"), results.filter { it.check == "TextContrastCheck" }.mapNotNull { it.elementText }.toSet())
        assertEquals("only that check's", emptyList<AtfResult>(), results.filter { it.check != "TextContrastCheck" && (it.elementText != null || it.elementTextCount != null) })
    }

    /** How many elements say a text, in every window and whatever ATF found on them: so many the kit must have measured. */
    @Test
    fun atfsContrastResultCountsTheElementsThatSayItsText() {
        measure {
            Column { Words("Alone"); Words("View details"); Words("View\u00a0 details "); Box(merging("pay").semantics { role = Role.Button }) { Words("Pay now") } }
            Dialog(onDismissRequest = {}) { Box(Modifier.background(Color.White)) { Words("View details") } }
        }
        fun counts(windows: List<View>) = compose.runOnUiThread<List<AtfResult>> { runJvmAtfInWindows(compose.activity.window.decorView) { windows }.results }
            .filter { it.elementText != null }.map { it.elementText!!.split(' ', '\u00a0').filter(String::isNotEmpty).joinToString(" ") to it.elementTextCount }.toSet()
        assertEquals(setOf("Alone" to 1, "View details" to 3, "Pay now" to 1), counts(WindowInspector.getGlobalWindowViews()))
    }

    /** The characters izzy-ds takes for white space too (text-contrast.test.ts compares the two lists), and a cut that splits no character. */
    @Test
    fun bothSidesKnowTheSameWhiteSpace() {
        val odd = "\u001c\u0085\u00a0\u1680\u2003\u2028\u202f\u205f\u3000\ufeff\n\t"
        val long = "One" + odd.repeat(20) + "two"
        assertEquals(digestOf("One two"), digestOf(long))
        assertEquals("no letter of a script is one", false, digestOf("One\u200btwo") == digestOf("One two"))
        val party = "\uD83C\uDF89"
        assertEquals("x".repeat(200) + party, cutText("x".repeat(200) + party + "more"))
        assertEquals("x".repeat(199) + party, cutText("x".repeat(199) + party + "more"))
        assertEquals("x".repeat(201), cutText("x".repeat(300)))
    }

    /** A text over 200 characters is written cut, so both sides give the digest of all of it, with white space as one space. */
    @Test
    fun aLongTextIsKnownByTheDigestOfAllOfIt() {
        val long = "One senior team brings the thinking, the plan and the execution. ".repeat(4)
        val c = measure { Column { Words(long.trim()); Words(long.replace(". ", ".\n")); Words(long + "Then more."); Words("Short") } }
        val results = compose.runOnUiThread<List<AtfResult>> { runJvmAtfInWindows(compose.activity.window.decorView) { WindowInspector.getGlobalWindowViews() }.results }
        val digest = "sha256:5f8da9ccdbb7959d459e3c3ed3fb5b2fb42d1a3fa7f5579def61f6960fe58ca3"
        assertEquals(listOf(digest, digest), c.elements.filter { it.text.startsWith("One") }.map { it.digest }.take(2))
        assertEquals(3, c.elements.filter { it.text.startsWith("One") }.count { it.digest != null && it.count == 1 && it.measured == 1 })
        assertEquals(listOf<String?>(null), c.elements.filter { it.text == "Short" }.map { it.digest })
        val said = results.filter { it.elementText != null }.map { Triple(it.elementText!!.take(5), it.elementTextDigest, it.elementTextCount) }.toSet()
        assertEquals(setOf(Triple("One s", digest, 2), Triple("One s", c.elements.first { it.digest != null && it.digest != digest }.digest, 1), Triple("Short", null, 1)), said)
    }

    // -- the budget

    @Test
    fun aScreenAboveTheBudgetIsNotVerified() {
        measure { Words("Too large") }
        val c = compose.runOnUiThread<TextContrast> { WindowInspector.getGlobalWindowViews().let { w -> DrawnText.of(w, w.first(), maxPixels = 1_000) }.contrast }
        assertEquals(TextContrast(emptyList(), c.notVerified, 0), c)
        assertEquals(listOf("" to "too-large"), c.notVerified.map { it.text to it.reason })
        val many = measure { DrawnView { v -> repeat(2_001) { v.drawText("x", 5f, 50f, paint()) } } }
        assertEquals(emptyList<MeasuredText>() to listOf("too-large"), many.texts to many.notVerified.map { it.reason })
    }

    /** Two tall letters far apart: what lies between them is kept as ranges of one colour, not pixel by pixel. */
    @Test
    @Config(qualifiers = "w4000dp-h4000dp-160dpi")
    fun aVeryLargePreviewIsMeasuredOrSaysWhyNot() {
        fun huge(words: String, size: Int, behind: Brush) = compose.run {
            val c = measure { Box(Modifier.requiredSize(3984.dp).background(behind)) { BasicText(words, style = TextStyle(color = ink, fontSize = size.sp), softWrap = false) } }
            c.texts.map { it.ratio } to c.notVerified.map { it.reason to it.detail }
        }
        val apart = huge("|   |", 3000, Brush.verticalGradient(listOf(Color.White, Color.Black)))
        assertEquals(emptyList<Pair<String, String>>(), apart.second)
        assertTrue("$apart", apart.first.single() < 4.5)
        // more than there is room for: refused before it is kept
        val heavy = huge("\u2588\u2588", 2800, SolidColor(Color.White))
        assertEquals(emptyList<Double>() to listOf("too-large" to "the letters, and the gaps between them, come to more than 6000000 pixels to keep"), heavy)
    }

    private fun lines(colour: (Int) -> Int) = android.graphics.BitmapShader(Bitmap.createBitmap(IntArray(64) { colour(it) }, 64, 1, Bitmap.Config.ARGB_8888), android.graphics.Shader.TileMode.REPEAT, android.graphics.Shader.TileMode.REPEAT)

    /** A window above can split each range of a gap into as many as it has pixels: counted before they are made. */
    @Test
    @Config(qualifiers = "w4000dp-h4000dp-160dpi")
    fun aWindowThatSplitsTheGapsStaysInTheBudget() {
        val still = PopupProperties(flags = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE)
        fun under(veil: Brush) = measure {
            Box(Modifier.requiredSize(3984.dp).background(Color.White)) { BasicText("|    |", style = TextStyle(color = ink, fontSize = 3000.sp), softWrap = false) }
            Popup(properties = still) { Box(Modifier.requiredSize(3984.dp).background(veil)) }
        }.let { c -> c.texts.size to c.notVerified.map { it.reason } }
        assertEquals("one colour", 1 to emptyList<String>(), under(SolidColor(Color(0x203355FF))))
        assertEquals("a gradient, which is drawn as a fine pattern", 0 to listOf("too-large"), under(Brush.horizontalGradient(listOf(Color(0x203355FF), Color(0x60FF5533)))))
        assertEquals("a line of its own colour for each pixel", 0 to listOf("too-large"), under(androidx.compose.ui.graphics.ShaderBrush(lines { if (it % 2 == 0) 0x20FF0000 else 0x200000FF })))
    }

    /** The search has an end too: many texts over the same large area, or one that is hard to search. */
    @Test
    @Config(qualifiers = "w4000dp-h4000dp-160dpi")
    fun theWorkOfTheMeasurementHasAnEnd() {
        fun timed(what: String, content: @Composable () -> Unit): Pair<Int, List<String>> {
            val start = System.nanoTime()
            val c = measure(content)
            val took = (System.nanoTime() - start) / 1_000_000_000
            println("izzy-ds work: $what took $took s: ${c.texts.size} texts, ${c.notVerified.map { it.detail }}")
            assertTrue("$what took $took s", took < 60)
            return c.texts.size to c.notVerified.map { it.reason }
        }
        val large = Modifier.requiredSize(3900.dp)
        assertEquals(0 to listOf("too-large"), timed("300 texts at one place") {
            AndroidView({ Drawn(it) { c -> repeat(300) { i -> c.drawText("|    |", 5f + i % 3, 3000f, paint(3000f)) } } }, large)
        })
        val still = PopupProperties(flags = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE)
        fun tinted(windows: Int): @Composable () -> Unit = { Words("Beneath"); repeat(windows) { Popup(properties = still) { Box(large.background(Color(0x083355FF))) } } }
        assertEquals("a few windows are measured", 1 to emptyList<String>(), timed("a text under three windows without text", tinted(3)))
        assertEquals("each window is drawn whole, with text or without", 0 to listOf("too-large"), timed("a text under 40 windows without text", tinted(40)))
        val thin = timed("two copies, narrow and tall") {
            AndroidView({ Drawn(it) { c -> c.scale(0.02f, 40f); repeat(2) { c.drawText("| | | | |", 100f, 60f, paint(60f).apply { letterSpacing = 40f }) } } }, large)
        }
        assertTrue("$thin", thin.first + thin.second.size > 0)
    }
}
