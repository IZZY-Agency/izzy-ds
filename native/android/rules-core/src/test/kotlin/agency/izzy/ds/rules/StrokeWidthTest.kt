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
        // a member of a written receiver is a runtime value, as this.size is: it passes with a factor, a number added does not
        "fun LayoutCoordinates.outlineStroke() = Stroke(size.width.toFloat() / 8f)" to emptyList(),
        "fun LayoutCoordinates.outlineStroke() = Stroke(this.size.width.toFloat() / 8f)" to emptyList(),
        "fun LayoutCoordinates.outlineStroke() = remember { Stroke(size.width / 8f) }" to emptyList(),
        "fun LayoutCoordinates.outlineStroke() = Stroke((size.width + 2f) / 8f)" to listOf("raw 2f"),
        "fun LayoutCoordinates.outlineStroke() = Stroke(theme.line / 8f)" to listOf("token theme.line / 8f"),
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
    )

    @Test
    fun `a size of the file under an operation is an unknown value`() = assertEach(
        "fun a() { val bounds = Size(24f, 16f) * 2f; Stroke(bounds.width) }" to listOf("token bounds.width"),
        "fun DrawScope.a() { val bounds = Size(24f, size.height) * 2f; Stroke(bounds.height / 12f) }" to listOf("token bounds.height"),
        "fun DrawScope.a() { val bounds = Size(24f, size.height); val twice = bounds * 2f; Stroke(twice.height / 12f) }" to listOf("token twice.height"),
        "fun DrawScope.a() { val bounds = Size(24f, size.height); val wide = bounds.copy(width = 8f); Stroke(wide.width) }" to listOf("token wide.width"),
        "fun DrawScope.a() { val bounds = Size(24f, size.height); Stroke(bounds.center.y / 12f) }" to listOf("token bounds.center.y"),
        "fun DrawScope.a() { val bounds = size * 0.5f; Stroke(bounds.width / 12f) }" to emptyList(),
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
        "fun DrawScope.a() = Stroke(size.let { it.width.toInt() / 12f })",
        "fun DrawScope.a() { val box = size; Stroke(box.let { it.width / 12f }) }",
        "fun a(density: Density) = Stroke(density.run { DsBorder.width.toPx() })",
        "fun a() = Stroke(LocalDensity.current.run { DsBorder.width.toPx() })",
    )

    @Test
    fun `reads let on a runtime value, whose it is one too`() = assertEach(
        "@Composable fun Ring(line: Dp?) = Canvas(Modifier) { Stroke(line?.let { it.toPx() } ?: DsBorder.width.toPx()) }" to emptyList(),
        "@Composable fun Ring(line: Dp?) = Canvas(Modifier) { Stroke(line?.let { it.toPx() * 2 } ?: DsBorder.width.toPx()) }" to emptyList(),
        "fun DrawScope.a(style: LineStyle) = Stroke(style.line.let { width -> width.toPx() })" to emptyList(),
        "fun DrawScope.a(line: Dp) = Stroke(line.let { it.toPx() + 2f })" to listOf("raw 2f"),
        "fun DrawScope.a(line: Dp) = Stroke(line.let { brandLine() })" to listOf("token brandLine()"),
        // a literal, a call's result and run stay unknown values
        "fun DrawScope.a() = Stroke(0.5f.let { it * 2 })" to listOf("token 0.5f.let { it * 2 }"),
        "fun DrawScope.a() = Stroke(brandLine().let { it.toPx() })" to listOf("token brandLine().let { it.toPx() }"),
        "fun DrawScope.a(line: Dp) = Stroke(line.run { toPx() })" to listOf("token line.run { toPx() }"),
    )

    @Test
    fun `reports the amounts let and run are built from`() = assertEach(
        "fun DrawScope.a() = Stroke(size.let { it.minDimension / 12f + 2f })" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(size.run { minDimension / 12f + 2f })" to listOf("raw 2f"),
        // on anything else they are not followed
        "fun DrawScope.a() = Stroke(3f.let { it * 2 })" to listOf("token 3f.let { it * 2 }"),
        "fun DrawScope.a() { val line = 3f; Stroke(line.let { it * 2 }) }" to listOf("token line.let { it * 2 }"),
        "fun DrawScope.a() = Stroke(brandLine().let { it * 2 })" to listOf("token brandLine().let { it * 2 }"),
        "fun DrawScope.a() = Stroke(0.5f.let { t -> lerp(DsBorder.width.toPx(), size.width / 4, fraction = t) })" to
            listOf("token 0.5f.let { t -> lerp(DsBorder.width.toPx(), size.width / 4, fraction = t) }"),
        "fun a(style: LineStyle) = Stroke(style.run { line * 2 })" to listOf("token style.run { line * 2 }"),
        // nor is anything but a known member of it
        "fun Size.fixedWidth() = 24f\nfun DrawScope.ring() = Stroke(size.let { it.fixedWidth() })" to listOf("token it.fixedWidth()"),
        "fun Size.fixedWidth() = 24f\nfun DrawScope.ring() = Stroke(size.run { this.fixedWidth() })" to listOf("token this.fixedWidth()"),
        "fun DrawScope.ring() = Stroke(size.let { it.brandWidth / 2 })" to listOf("token it.brandWidth"),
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
        "fun ring(d: Density, scale: Float) = Stroke((2f * d.density) * scale)" to listOf("raw 2f"),
        "fun ring(d: Density, scale: Float) = Stroke(scale * 2f * d.density)" to listOf("raw 2f"),
        "fun a(density: Density) = Stroke(DsBorder.width.value * 2f * density.density)" to listOf("raw 2f"),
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
        "fun DrawScope.a() = Stroke(maxOf((1f), size.minDimension / 12))",
    )

    @Test
    fun `any other bound is an amount`() = assertEach(
        "fun DrawScope.a() = Stroke(maxOf(2f, DsBorder.width.toPx()))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().coerceAtLeast(2f))" to listOf("raw 2f"),
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx().coerceAtMost(1f))" to listOf("raw 1f"),
        "fun DrawScope.a() = Stroke(minOf(1f, DsBorder.width.toPx()))" to listOf("raw 1f"),
        "fun DrawScope.a() = Stroke((size.minDimension / 12).coerceIn(1f, 8f))" to listOf("raw 8f"),
        "fun ring(px: Float) { val lower = -1f; Stroke(px.coerceAtLeast(lower)) }" to listOf("raw -1f"),
        "fun ring(px: Float) = Stroke(px.coerceAtLeast(-1f))" to listOf("raw -1f"),
        "fun DrawScope.a() { val hair = 1f; Stroke(maxOf(hair, size.minDimension / 12)) }" to listOf("raw 1f"),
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
    fun `a getter that reads its own component comes to an end`() = assertEach(
        "val bounds: Size get() = Size(if (true) 24f else bounds.width, 0f)\nfun ring() = Stroke(bounds.width)" to listOf("raw 24f"),
        "val a: Size get() = Size(b.width, 0f)\nval b: Size get() = Size(a.width, 0f)\nfun ring() = Stroke(a.width)" to emptyList(),
    )

    @Test
    fun `a chain that doubles at each step is walked once`() {
        // test input: 2^60 ways from the last width to the first
        val chain = (1..60).joinToString("\n") { "val b$it = Size(b${it - 1}.width + b${it - 1}.width, 0f)" }
        assertEach("fun ring() {\nval b0 = Size(24f, 0f)\n$chain\nStroke(b60.width)\n}" to listOf("raw 24f"))
    }

    @Test
    fun `many strokes share one walk of a long chain of components`() {
        // test input: every stroke names a component at the end of one chain
        val n = 4_000
        val chain = (1..n).joinToString("\n") { "val b$it = Size(b${it - 1}.width, 0f)" }
        val strokes = (1..n).joinToString("\n") { "Stroke(b$n.width)" }
        assertPass("fun DrawScope.ring() {\nval b0 = size\n$chain\n$strokes\n}")
    }

    @Test
    fun `a width made of more than the budget is an unknown value`() {
        // test input: a chain longer than any a person writes, with a literal at its end
        val chain = (1..MAX_SITE_EXPRESSIONS).joinToString("\n") { "val v$it = v${it - 1}" }
        assertEach("fun ring() {\nval v0 = 24f\n$chain\nStroke(v$MAX_SITE_EXPRESSIONS + 0f)\n}" to listOf("token v$MAX_SITE_EXPRESSIONS + 0f"))
    }

    @Test
    fun `an amount is judged at each position it goes to`() = assertEach(
        "fun demo(measured: Float) { val edge = maxOf(1f, measured); Stroke(edge); WindowInsets(top = edge.roundToInt()) }" to listOf("raw 1f"),
        "fun demo(measured: Float) { val edge = maxOf(1f, measured); WindowInsets(top = edge.roundToInt()); Stroke(edge) }" to listOf("raw 1f"),
    )

    @Test
    fun `a long chain of conversions is walked once`() {
        // test input: one amount converted again and again
        val chain = ".toFloat()".repeat(20_000)
        assertPass("fun DrawScope.a() = Stroke(DsBorder.width.toPx()$chain)", "fun DrawScope.a() = Stroke(size.width$chain / 12)")
    }
}
