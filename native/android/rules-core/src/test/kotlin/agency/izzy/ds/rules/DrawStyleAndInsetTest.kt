package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

/** Values that are judged where they are built or are the system's: a draw style, an AndroidX inset (issue 165). Each input is a test input. */
class DrawStyleAndInsetTest {
    private val settings = TokenSettings(setOf("DsBorder.width", "DsSpace.top", "DsColor.line", "DsType.body"), emptySet())

    private val imports = """
        import androidx.compose.foundation.Canvas
        import androidx.compose.foundation.layout.WindowInsets
        import androidx.compose.ui.draw.drawBehind
        import androidx.compose.ui.geometry.Offset
        import androidx.compose.ui.geometry.Size
        import androidx.compose.ui.graphics.PointMode
        import androidx.compose.ui.graphics.drawscope.Fill
        import androidx.compose.ui.graphics.drawscope.Stroke
        import androidx.compose.ui.util.lerp
        import androidx.core.view.WindowInsetsCompat
        import kotlin.math.max
    """.trimIndent()

    /** Both rules' findings on [code], in document order, as `rule text`. */
    private fun found(code: String): List<String> {
        val file = parse(imports + "\n" + code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse: $code")
        return assertTimeoutPreemptively<List<Violation>>(Duration.ofSeconds(10)) {
            RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings)
        }.sortedBy { it.element.textRange.startOffset }
            .map { (if (it.ruleId == RuleIds.RAW_VALUE) "raw " else "token ") + it.element.text }
    }

    private fun assertEach(vararg rows: Pair<String, List<String>>) =
        assertEquals(rows.toList(), rows.map { (code, _) -> code to found(code) })

    private fun assertPass(vararg rows: String) = assertEach(*rows.map { it to emptyList<String>() }.toTypedArray())

    // ---- Where a draw style is kept ----

    @Test
    fun `a draw style is judged where it is built, not where it is named`() = assertEach(
        "fun a() { val outline = remember { Stroke(width = 2f) }; Canvas(Modifier) { drawRect(DsColor.line, style = outline) } }" to listOf("raw 2f"),
        "fun a() { val outline = remember { Stroke(Stroke.HairlineWidth) }; Canvas(Modifier) { drawRect(DsColor.line, style = outline) } }" to emptyList(),
        "fun a() { val outline = Stroke(DsBorder.width.toPx()); val ring = outline; Canvas(Modifier) { drawRect(DsColor.line, style = ring) } }" to emptyList(),
        "fun a() { val ring = with(LocalDensity.current) { Stroke(DsBorder.width.toPx()) }; Canvas(Modifier) { drawRect(DsColor.line, style = ring) } }" to emptyList(),
        "fun DrawScope.a(on: Boolean) = drawRect(DsColor.line, style = if (on) Fill else Stroke(DsBorder.width.toPx()))" to emptyList(),
        "fun DrawScope.a(on: Boolean) = drawRect(DsColor.line, style = if (on) Fill else Stroke(2f))" to listOf("raw 2f"),
        "fun DrawScope.a() { val ring = Fill; drawRect(DsColor.line, style = ring) }" to emptyList(),
        "fun a() { val ring = remember { brandStyle() }; Text(t, style = ring) }" to listOf("token ring"),
        "fun a(on: Boolean) = Text(t, style = if (on) DsType.body else brandStyle())" to listOf("token brandStyle()"),
        "fun a() { var ring = Stroke(DsBorder.width.toPx()); Canvas(Modifier) { drawRect(DsColor.line, style = ring) } }" to listOf("token ring"),
    )

    // ---- AndroidX insets ----

    @Test
    fun `a system inset read through AndroidX passes`() = assertPass(
        "fun topOnly(insets: WindowInsetsCompat) = WindowInsets(top = insets.getInsets(WindowInsetsCompat.Type.ime()).top)",
        "fun topOnly(insets: WindowInsetsCompat?) = WindowInsets(top = insets?.getInsets(WindowInsetsCompat.Type.ime())?.top ?: 0)",
        "fun all(insets: WindowInsetsCompat) { val ime = insets.getInsets(WindowInsetsCompat.Type.ime()); WindowInsets(ime.left, ime.top, ime.right, ime.bottom) }",
        "fun a(insets: androidx.core.view.WindowInsetsCompat) = WindowInsets(top = insets.getInsetsIgnoringVisibility(types).top)",
    )

    @Test
    fun `an alias of the AndroidX type counts unless the file declares a class of its name`() {
        val alias = "import androidx.compose.foundation.layout.WindowInsets\nimport androidx.core.view.WindowInsetsCompat as Compat\n"
        val copy = "fun copy(i: Compat) = WindowInsets(top = i.getInsets(1).top)"
        val nested = "class Screen { class Compat { fun getInsets(mask: Int) = androidx.core.graphics.Insets.of(0, 24, 0, 0) }; $copy }"

        assertEquals(emptyList(), TokenUseAnalyzer.analyze(parse(alias + copy), settings).map { it.element.text })
        assertEquals(listOf("i.getInsets(1).top"), TokenUseAnalyzer.analyze(parse(alias + nested), settings).map { it.element.text })
    }

    @Test
    fun `what only looks like an AndroidX inset is reported`() = assertEach(
        "fun a() = WindowInsets(top = brand.getInsets(types).top)" to listOf("token brand.getInsets(types).top"),
        "fun a(insets: BrandInsets) = WindowInsets(top = insets.getInsets(types).top)" to listOf("token insets.getInsets(types).top"),
        "fun a(insets: WindowInsetsCompat) = WindowInsets(top = insets.getInsets(types).top + 8)" to listOf("raw 8"),
        "class Screen { class WindowInsetsCompat { fun getInsets(mask: Int) = Insets.of(0, 24, 0, 0) }; fun copy(i: WindowInsetsCompat) = WindowInsets(top = i.getInsets(1).top) }" to
            listOf("token i.getInsets(1).top"),
        "class WindowInsetsCompat\nfun a(insets: WindowInsetsCompat) = WindowInsets(top = insets.getInsets(types).size)" to
            listOf("token insets.getInsets(types).size"),
    )
}
