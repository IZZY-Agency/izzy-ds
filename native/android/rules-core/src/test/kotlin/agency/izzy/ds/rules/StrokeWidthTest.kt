package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

/** What a stroke's width is made of: whose size, which component, which factor (issue 165). Each input is a test input. */
class StrokeWidthTest {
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

    // ---- Whose size it is ----

    @Test
    fun `the nearest receiver that draws gives the size, inside a class with a size of its own too`() = assertPass(
        "class Ring(private val size: Size) { fun a() = Modifier.drawBehind { drawCircle(DsColor.line, style = Stroke(size.minDimension / 12f)) } }",
        "class Ring { val size = brandBox(); fun a() = Modifier.drawBehind { drawCircle(DsColor.line, style = Stroke(size.minDimension / 12f)) } }",
        "class Ring { val size = brandBox(); fun DrawScope.a() = Stroke(size.minDimension / 12f) }",
        "class Ring { val size = brandBox(); fun ContentDrawScope.draw() = Stroke(size.minDimension / 12f) }",
        "class Ring { val size = brandBox(); fun a() = Canvas(Modifier) { rotate(45f) { Stroke(size.minDimension / 12f) } } }",
        "class Ring { val size = brandBox(); fun a() = Canvas(Modifier) { listOf(1).forEach { Stroke(this.size.minDimension / 12f) } } }",
        "class Ring { val size = brandBox(); fun a() = Modifier.drawWithCache { onDrawBehind { Stroke(size.minDimension / 12f) } } }",
        "class Ring(size: Box) { fun DrawScope.a() = Stroke(size.minDimension / 12f) }",
        "val size = brandBox()\nfun DrawScope.a() = Stroke(size.minDimension / 12f)",
        // a receiver without a size leaves the drawing's in reach
        "fun DrawScope.a(density: Density) = with(density) { Stroke(size.minDimension / 12f) }",
        "fun DrawScope.a() = with(LocalDensity.current) { Stroke(size.minDimension / 12f) }",
        "fun a(scope: DrawScope) = with(scope) { Stroke(size.minDimension / 12f) }",
        // a lambda of a function the file does not explain may draw
        "fun a() = chart { Stroke(size.minDimension / 12f) }",
        "fun Modifier.a() = brandBehind { Stroke(size.minDimension / 12f) }",
    )

    @Test
    fun `a size of anything else is not the drawing's`() = assertEach(
        "fun LayoutCoordinates.outlineStroke() = Stroke(size.width.toFloat() / 8f)" to listOf("token size.width.toFloat() / 8f"),
        "fun LayoutCoordinates.outlineStroke() = remember { Stroke(size.width / 8f) }" to listOf("token size.width / 8f"),
        "fun a() = with(list) { Stroke(size.width / 8f) }" to listOf("token size.width / 8f"),
        "fun DrawScope.a(points: List<Offset>) = with(points) { Stroke(size.toFloat() / 8f) }" to listOf("token size.toFloat() / 8f"),
        "class Ring { val size = brandBox(); fun a() = Stroke(size.width / 8f) }" to listOf("token size.width / 8f"),
        "class Ring { val size = brandBox(); fun DrawScope.a() = Stroke(this@Ring.size.width / 8f) }" to listOf("token this@Ring.size.width / 8f"),
        "fun DrawScope.a() { val size = brandBox(); Stroke(size.width / 8f) }" to listOf("token size.width / 8f"),
        "fun a() { val size = brandBox(); Canvas(Modifier) { Stroke(size.width / 8f) } }" to listOf("token size.width / 8f"),
    )

    // ---- Which component ----

    @Test
    fun `a sibling component is no part of the width`() = assertPass(
        "fun a() = Modifier.drawBehind { val bounds = Size(24f, size.height); Stroke(bounds.height / 12f) }",
        "fun DrawScope.a() { val bounds = Size(height = size.height, width = 24f); Stroke(bounds.height / 12f) }",
        "fun DrawScope.a() { val bounds = Size(brandLine(), size.height); Stroke(bounds.height / 12f) }",
        "fun DrawScope.a() { val (w, h) = Size(24f, size.height); Stroke(h / 12f) }",
        "fun DrawScope.a() { val (w, h) = Size(brandLine(), size.height); Stroke(h) }",
        "fun DrawScope.a() { val tip = Offset(24f, size.height); val end = tip; Stroke(end.y / 12f) }",
        "fun DrawScope.a(on: Boolean) { val bounds = if (on) Size(24f, size.height) else size; Stroke(bounds.height / 12f) }",
        "fun DrawScope.a() = Stroke(Size(24f, size.height).height / 12f)",
        // which component it is cannot be told
        "fun DrawScope.a() { val bounds = Size(24f, size.height); Stroke(bounds.minDimension / 12f) }",
        "fun DrawScope.a() { val bounds = Size(24f, size.height) * 2f; Stroke(bounds.height / 12f) }",
        "fun DrawScope.a() { val bounds = Size(24f, size.height); val twice = bounds * 2f; Stroke(twice.height / 12f) }",
        "fun DrawScope.a() { val bounds = Size(24f, size.height); Stroke(bounds.center.y / 12f) }",
    )

    @Test
    fun `the component a width reads is followed`() = assertEach(
        "fun DrawScope.a() { val bounds = Size(24f, size.height); Stroke(bounds.width / 12f) }" to listOf("raw 24f"),
        "fun DrawScope.a() { val bounds = Size(height = size.height, width = 24f); Stroke(bounds.width / 12f) }" to listOf("raw 24f"),
        "fun DrawScope.a() { val (w, h) = Size(24f, size.height); Stroke(w / 12f) }" to listOf("raw 24f"),
        "fun DrawScope.a() { val tip = Offset(size.width, 24f); Stroke(tip.y) }" to listOf("raw 24f"),
        "fun DrawScope.a() { val bounds = Size(brandLine(), size.height); Stroke(bounds.width) }" to listOf("token brandLine()"),
        "fun DrawScope.a(on: Boolean) { val bounds = if (on) Size(24f, size.height) else size; Stroke(bounds.width / 12f) }" to listOf("raw 24f"),
    )

    // ---- let and run ----

    @Test
    fun `reads let and run with a lambda in place`() = assertPass(
        "fun DrawScope.a() = Stroke(size.let { it.minDimension / 12f })",
        "fun DrawScope.a() = Stroke(size.let { box -> box.minDimension / 12f })",
        "fun DrawScope.a() = Stroke(size.run { minDimension / 12f })",
        "fun DrawScope.a() = Stroke(size.run { minOf(width, this.height) / 12f })",
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().let { it * 2 })",
        "fun DrawScope.a(line: Float?) = Stroke(line?.let { it * 2 } ?: DsBorder.width.toPx())",
    )

    @Test
    fun `reports the amounts let and run are built from`() = assertEach(
        "fun DrawScope.a() = Stroke(size.let { it.minDimension / 12f + 2f })" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(size.run { minDimension / 12f + 2f })" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(3f.let { it * 2 })" to listOf("raw 3f"),
        "fun DrawScope.a() = Stroke(brandLine().let { it * 2 })" to listOf("token brandLine()"),
        "fun DrawScope.a() = Stroke(size.run { 2f * density })" to listOf("raw 2f"),
    )

    // ---- Factors, floors, lerp ----

    @Test
    fun `a runtime value that passes alone passes with a factor`() = assertPass(
        "fun a(line: Float) = Stroke(width = line * 2)",
        "fun a(line: Float) = Stroke(width = line / 2f)",
        "fun a(style: LineStyle) = Stroke(width = style.line * 2)",
        "fun a() = lines.forEach { Stroke(it.width * 2) }",
        "fun LineStyle.a() = Stroke(this.line * 2)",
        "fun a() = Stroke(LocalLine.current * 2)",
        "fun a(line: Float) { val wide = line; Stroke(wide * 2) }",
        "fun a(line: Float, gap: Float) = Stroke((line + gap) * 0.5f)",
        "fun a(line: Float, progress: Float) = Stroke(line * (1f - progress))",
        "fun a(line: Float, pulse: Float) = Stroke(line * (pulse + 0.5f))",
        "class Dial(val size: Box) { fun a() = Stroke(width = size.width / 12) }",
        "fun DrawScope.a(size: Box) = Stroke(width = size.width / 12)",
    )

    @Test
    fun `what is reported alone is reported with a factor, and so is an added amount`() = assertEach(
        "fun a() = Stroke(width = theme.line * 2)" to listOf("token theme.line * 2"),
        "fun a() { var line = 2f; Stroke(line * 2) }" to listOf("token line * 2"),
        "fun a(line: Float) = Stroke((line + 2f) * 0.5f)" to listOf("raw 2f"),
        "fun a(line: Float) = Stroke(line * 2 + 3f)" to listOf("raw 3f"),
        "fun a(line: Float) = Stroke((line + 1f) * 0.5f)" to listOf("token (line + 1f) * 0.5f"),
        "fun a(progress: Float) = Stroke(brandLine() * (1f - progress))" to listOf("token brandLine() * (1f - progress)"),
        // a token's number converted by hand
        "fun a(density: Float) = Stroke((DsBorder.width.value + 2f) * density)" to listOf("raw 2f"),
        "fun a() = Stroke((DsBorder.width.value + 2f) * density)" to listOf("raw 2f"),
        "fun a() = Stroke((DsBorder.width.value - 1f) * LocalDensity.current.density)" to listOf("raw 1f"),
        "fun a() = Stroke(DsBorder.width.value * density)" to emptyList(),
    )

    @Test
    fun `a density converts an amount and is none, so a number it multiplies is one`() = assertEach(
        "fun a(density: Density) = Stroke(2f * density.density)" to listOf("raw 2f"),
        "fun a() = Stroke(2f * LocalDensity.current.density)" to listOf("raw 2f"),
        "fun a() = Stroke(LocalDensity.current.fontScale * 2f)" to listOf("raw 2f"),
        "fun a() { val scale = LocalDensity.current.density; val line = 2f; Stroke(line * scale) }" to listOf("raw 2f"),
        "fun a(density: Density, line: Float) = Stroke((line + 1f) * density.density)" to listOf("raw 1f"),
        "fun a(density: Density) = Stroke(brandLine() * density.density)" to listOf("token brandLine()"),
        "fun a(density: Density) = Stroke(DsBorder.width.value * density.density)" to emptyList(),
        "fun a(density: Density, line: Float) = Stroke(line * density.density)" to emptyList(),
        "fun DrawScope.a(line: Float) = Stroke(line * density)" to emptyList(),
        "fun DrawScope.a(density: Density) = Stroke(size.minDimension / 12 * density.density)" to emptyList(),
        // a member of that name on another type is a runtime value like any other
        "fun a(dots: DotStyle) = Stroke(2f * dots.density)" to emptyList(),
    )

    @Test
    fun `a floor of one pixel passes`() = assertPass(
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().coerceAtLeast(1f))",
        "fun DrawScope.a() = Stroke((size.minDimension / 12).coerceAtLeast(1f))",
        "fun DrawScope.a() = Stroke(maxOf(1f, DsBorder.width.toPx()))",
        "fun DrawScope.a() = Stroke(max(DsBorder.width.toPx(), 1.0f))",
        "fun DrawScope.a() = Stroke((size.minDimension / 12).coerceIn(1f, DsBorder.width.toPx()))",
        "fun DrawScope.a() { val hair = 1f; Stroke(maxOf(hair, size.minDimension / 12)) }",
    )

    @Test
    fun `any other bound is an amount`() = assertEach(
        "fun DrawScope.a() = Stroke(maxOf(2f, DsBorder.width.toPx()))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().coerceAtLeast(2f))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().coerceAtMost(1f))" to listOf("raw 1f"),
        "fun DrawScope.a() = Stroke(minOf(1f, DsBorder.width.toPx()))" to listOf("raw 1f"),
        "fun DrawScope.a() = Stroke((size.minDimension / 12).coerceIn(1f, 8f))" to listOf("raw 8f"),
        "fun DrawScope.a() = Stroke(maxOf(1f, 3f))" to listOf("raw 1f", "raw 3f"),
        "fun DrawScope.a() = Stroke(maxOf(1f, brandLine()))" to listOf("token brandLine()"),
        "fun a(top: Int) = WindowInsets(top = maxOf(1, top))" to listOf("raw 1"),
    )

    @Test
    fun `lerp's fraction is found by its name or its place`() = assertEach(
        "fun DrawScope.a() = Stroke(lerp(fraction = 0.5f, start = size.minDimension / 12f, stop = 2f))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(lerp(size.minDimension / 12f, fraction = 0.5f, stop = 2f))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(lerp(3f, size.minDimension / 12f, 0.5f))" to listOf("raw 3f"),
        "fun DrawScope.a() = Stroke(lerp(start = 0f, stop = DsBorder.width.toPx(), fraction = 0.5f))" to emptyList(),
    )

    // ---- drawPoints' mode ----

    @Test
    fun `a PointMode is known by its declared type and through a val`() = assertEach(
        "fun DrawScope.dots(points: List<Offset>, mode: PointMode) = drawPoints(points, mode, DsColor.line, 3f)" to listOf("raw 3f"),
        "fun DrawScope.dots(points: List<Offset>) { val mode = PointMode.Lines; drawPoints(points, mode, DsColor.line, 3f) }" to listOf("raw 3f"),
        "fun DrawScope.dots(points: List<Offset>, mode: PointMode) = drawPoints(points, mode, DsColor.line, DsBorder.width.toPx())" to emptyList(),
        "fun a(points: FloatArray, from: Int) = canvas.drawPoints(points, from, 8, 3f)" to emptyList(),
    )

    // ---- Cost ----

    @Test
    fun `a long chain of conversions is walked once`() {
        // test input: one amount converted again and again
        val chain = ".toFloat()".repeat(20_000)
        assertPass("fun DrawScope.a() = Stroke(DsBorder.width.toPx()$chain)", "fun DrawScope.a() = Stroke(size.width$chain / 12)")
    }
}
