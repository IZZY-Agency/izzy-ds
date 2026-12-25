package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The bare pixel amounts of issue 165: a stroke's width, and a `WindowInsets` the app builds. Each input is a test input. */
class PixelAmountTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(setOf("DsBorder.width", "DsSpace.top", "DsColor.line"), emptySet())

    private val imports = """
        import androidx.compose.foundation.layout.WindowInsets
        import androidx.compose.foundation.layout.asPaddingValues
        import androidx.compose.foundation.layout.systemBars
        import androidx.compose.ui.geometry.Offset
        import androidx.compose.ui.graphics.PointMode
        import androidx.compose.ui.graphics.StrokeCap
        import androidx.compose.ui.graphics.drawscope.Stroke
        import androidx.compose.ui.util.lerp
        import kotlin.math.sqrt
    """.trimIndent()

    /** Both rules' findings on [code], under Compose's [imports], in document order, as `rule text`. */
    private fun found(code: String, imports: String = this.imports): List<String> {
        val file = parse(imports + "\n" + code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse: $code")
        return (RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings))
            .sortedBy { it.element.textRange.startOffset }
            .map { (if (it.ruleId == RuleIds.RAW_VALUE) "raw " else "token ") + it.element.text }
    }

    private fun assertEach(rows: List<Pair<String, List<String>>>, imports: String = this.imports) =
        assertEquals(rows, rows.map { (code, _) -> code to found(code, imports) })

    private fun assertPass(vararg rows: String) = assertEach(rows.map { it to emptyList() })

    // ---- Stroke widths (point 1) ----

    @Test
    fun `reports a literal stroke width, wherever the stroke is drawn or built`() = assertEach(
        listOf(
            "fun DrawScope.a() = drawRect(DsColor.line, style = Stroke(width = 2f))" to listOf("raw 2f"),
            "fun DrawScope.a() = drawCircle(DsColor.line, style = Stroke(2f, cap = StrokeCap.Round))" to listOf("raw 2f"),
            "fun DrawScope.a() = drawLine(DsColor.line, from, to, strokeWidth = 3f)" to listOf("raw 3f"),
            "fun DrawScope.a() = drawLine(DsColor.line, Offset(0f, y), Offset(8f, y), 3f)" to listOf("raw 3f"),
            "fun DrawScope.a(tip: Offset) = drawLine(DsColor.line, from, tip, 3f, StrokeCap.Round)" to listOf("raw 3f"),
            "fun DrawScope.a() { val from = Offset.Zero; drawLine(DsColor.line, from, to, 3f) }" to listOf("raw 3f"),
            "fun DrawScope.a() = drawPoints(points, PointMode.Lines, DsColor.line, strokeWidth = 4f)" to listOf("raw 4f"),
            "fun DrawScope.a() = drawPoints(points, PointMode.Lines, DsColor.line, 4f)" to listOf("raw 4f"),
            "fun a(scope: DrawScope) = scope.drawLine(DsColor.line, from, to, strokeWidth = 3f)" to listOf("raw 3f"),
            "val ring = Stroke(width = 5f)" to listOf("raw 5f"),
            "val outline = TextStyle(drawStyle = Stroke(width = 6f))" to listOf("raw TextStyle(drawStyle = Stroke(width = 6f))", "raw 6f"),
        ),
    )

    @Test
    fun `reports a Dp literal in a stroke width once, at the Dp`() = assertEach(
        listOf(
            "fun DrawScope.a() = drawRect(DsColor.line, style = Stroke(width = 2.dp.toPx()))" to listOf("raw 2.dp"),
            "fun DrawScope.a() { val line = 2.dp; drawLine(DsColor.line, from, to, strokeWidth = line.toPx()) }" to listOf("raw 2.dp"),
        ),
    )

    @Test
    fun `reports each number a stroke width can be, at the number, once`() = assertEach(
        listOf(
            "fun a(on: Boolean) = Stroke(width = if (on) 4f else 2f)" to listOf("raw 4f", "raw 2f"),
            "fun a() { val line = 2f; Stroke(width = line); Stroke(line) }" to listOf("raw 2f"),
            "fun a(on: Boolean) { val line by animateFloatAsState(if (on) 4f else 0f); Stroke(line) }" to listOf("raw 4f"),
            "fun a() = Stroke(width = remember { 3f })" to listOf("raw 3f"),
            "fun DrawScope.a() = Stroke(width = DsBorder.width.toPx() + 1f)" to listOf("raw 1f"),
            "fun a() = Stroke(width = 2.toFloat())" to listOf("raw 2"),
            "fun a() = Stroke(width = with(density) { 2f })" to listOf("raw 2f"),
        ),
    )

    @Test
    fun `reports an unknown stroke width, at that value`() = assertEach(
        listOf(
            "fun a() = Stroke(width = brandLine())" to listOf("token brandLine()"),
            "fun DrawScope.a() = Stroke(width = brandLine().toPx())" to listOf("token brandLine()"),
            "fun DrawScope.a() = drawLine(DsColor.line, from, to, strokeWidth = theme.line)" to listOf("token theme.line"),
            "fun a() { var line = 2f; Stroke(line) }" to listOf("token line"),
            "fun a() = Stroke(width = 2f * density)" to listOf("raw 2f"),
        ),
    )

    @Test
    fun `accepts a width computed from the drawing's own geometry or from a token, with numbers only as factors`() = assertPass(
        "fun DrawScope.a() = Stroke(width = size.minDimension / 12)",
        "fun DrawScope.a() = Stroke(width = size.minDimension * 0.08f)",
        "fun DrawScope.a() = Stroke(width = 0.08f * size.width)",
        "fun DrawScope.a() = Stroke(width = (size.width - size.height) / 2 / 3)",
        "fun a() = Canvas(Modifier) { drawLine(DsColor.line, from, to, strokeWidth = size.height / 20) }",
        "fun a() = Canvas(Modifier) { drawLine(DsColor.line, from, to, strokeWidth = this.size.height / 20) }",
        "fun a() = Canvas(Modifier) { drawRect(DsColor.line, style = Stroke(this@Canvas.size.height / 20)) }",
        "fun DrawScope.a() = Stroke(width = center.x / 6)",
        "fun DrawScope.a() = Stroke(width = drawContext.size.width / 6)",
        "fun DrawScope.a() = Stroke(width = size.center.x / 6)",
        "fun DrawScope.a() = Stroke(width = size.toRect().width / 6)",
        "fun a(scope: DrawScope) = Stroke(width = scope.size.width / 6)",
        "fun DrawScope.a() { val radius = size.minDimension / 2; val ring = radius / 6; Stroke(width = ring); Stroke(width = radius * 0.2f) }",
        "fun DrawScope.a() { val box = size; Stroke(width = box.width / 6) }",
        "fun DrawScope.a() { val (w, h) = size; Stroke(width = w / 6); Stroke(width = minOf(w, h) / 12) }",
        "fun DrawScope.a(progress: Float) = Stroke(width = size.minDimension * (1f - progress))",
        "fun DrawScope.a() { val slices = 12; Stroke(width = size.minDimension / slices) }",
        "fun DrawScope.a() = Stroke(width = size.minDimension * theme.ratio)",
        "fun DrawScope.a() { val box = Size(size.width / 2, size.height); Stroke(width = box.width / 6) }",
        "fun DrawScope.a() = Stroke(width = sqrt(size.width * size.height) / 40)",
        "fun DrawScope.a(t: Float) = Stroke(width = lerp(DsBorder.width.toPx(), size.width / 4, t))",
        "fun DrawScope.a() = Stroke(width = DsBorder.width.toPx() * 2)",
        "fun DrawScope.a() = Stroke(width = (DsBorder.width * 2).toPx())",
        "fun DrawScope.a() = Stroke(width = size.minDimension / 12 + DsBorder.width.toPx())",
        "fun DrawScope.a() = Stroke(width = (size.minDimension / 12).coerceAtLeast(DsBorder.width.toPx()))",
    )

    @Test
    fun `reports the pixels added to a drawing's geometry, and a calculation that starts from neither it nor a token`() = assertEach(
        listOf(
            "fun DrawScope.a() = Stroke(width = size.minDimension / 12 + 2f)" to listOf("raw 2f"),
            "fun DrawScope.a() = Stroke(width = (size.minDimension - 4f) / 12)" to listOf("raw 4f"),
            "fun DrawScope.a() { val inset = 4f; Stroke(width = (size.minDimension - inset) / 12) }" to listOf("raw 4f"),
            "fun DrawScope.a() = Stroke(width = (DsBorder.width.toPx() + 2f) * 0.5f)" to listOf("raw 2f"),
            "fun DrawScope.a() { val box = Size(24f, size.height); Stroke(width = box.width) }" to listOf("raw 24f"),
            "fun DrawScope.a() { val (w, h) = Size(24f, size.height); Stroke(width = w) }" to listOf("raw 24f"),
            "fun DrawScope.a() = Stroke(width = lerp(2f, size.width / 4, 0.5f))" to listOf("raw 2f"),
            "fun DrawScope.a() = Stroke(width = (size.minDimension + brandLine()) / 12)" to listOf("token brandLine()"),
            "fun a() = Stroke(width = theme.line * 2)" to listOf("token theme.line * 2"),
            "fun a() = Stroke(width = 2f * 3f)" to listOf("token 2f * 3f"),
            "fun DrawScope.a() = Stroke(width = 12f / size.minDimension)" to listOf("token 12f / size.minDimension"),
            "fun DrawScope.a() = Stroke(width = theme.line.toPx() * 2)" to listOf("token theme.line"),
        ),
    )

    @Test
    fun `a size the file declares is not the drawing's`() = assertEach(
        listOf(
            "fun DrawScope.a() { val size = brandBox(); Stroke(width = size.width / 12) }" to listOf("token size.width / 12"),
            "class Dial { val size = brandBox(); fun a() = Stroke(width = size.width / 12) }" to listOf("token size.width / 12"),
        ),
    )

    @Test
    fun `the other judged positions keep their convention, a calculation is an unknown value`() = assertEach(
        listOf(
            "fun a() = Modifier.size(maxWidth / 3)" to listOf("token maxWidth / 3"),
            "fun DrawScope.a() = Card(shape = RoundedCornerShape(size.height / 2)) {}" to listOf("token size.height / 2"),
            "fun DrawScope.a() = WindowInsets(top = size.height / 2)" to listOf("token size.height / 2"),
        ),
    )

    @Test
    fun `accepts a stroke width from a token, a hairline, zero and a runtime value`() = assertPass(
        "fun DrawScope.a() = drawRect(DsColor.line, style = Stroke(width = DsBorder.width.toPx()))",
        "fun DrawScope.a() = drawLine(DsColor.line, from, to, strokeWidth = DsBorder.width.toPx())",
        "fun DrawScope.a() = drawPoints(points, PointMode.Lines, DsColor.line, DsBorder.width.toPx())",
        "fun DrawScope.a() { val line = DsBorder.width.toPx(); drawLine(DsColor.line, from, to, strokeWidth = line) }",
        "fun a(density: Density) = Stroke(with(density) { DsBorder.width.toPx() })",
        "fun a(density: Density) = Stroke(density.run { DsBorder.width.toPx() })",
        "fun a() { val ring = with(LocalDensity.current) { Stroke(DsBorder.width.toPx()) } }",
        "fun a(density: Density) { val ring = remember(density) { Stroke(with(density) { DsBorder.width.toPx() }) } }",
        "fun DrawScope.a() = Stroke(maxOf(DsBorder.width.toPx(), DsBorder.width.toPx()))",
        "fun DrawScope.a(on: Boolean) = Stroke(if (on) DsBorder.width.toPx() else 0f)",
        "fun DrawScope.a() = drawLine(DsColor.line, from, to, strokeWidth = Stroke.HairlineWidth)",
        "val ring = Stroke(width = androidx.compose.ui.graphics.drawscope.Stroke.HairlineWidth)",
        "val ring = Stroke(0f)",
        "val ring = Stroke()",
        "fun DrawScope.a() = drawLine(DsColor.line, from, to)",
        "fun a(line: Float) = Stroke(width = line)",
        "fun DrawScope.a(line: Dp) = Stroke(width = line.toPx())",
    )

    @Test
    fun `judges a stroke's width alone, not its mitre, dashes or a line's ends`() = assertPass(
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx(), miter = 4f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 3f)))",
        "fun DrawScope.a() = Stroke(DsBorder.width.toPx(), 4f)",
        "fun DrawScope.a() = drawLine(DsColor.line, Offset(12f, 0f), Offset(12f, 24f), alpha = 0.5f)",
    )

    @Test
    fun `another drawLine, drawPoints or Stroke is not DrawScope's`() {
        assertPass(
            // android.graphics.Canvas: four coordinates and a Paint; an offset and a count
            "fun a(canvas: Canvas) = canvas.nativeCanvas.drawLine(0f, 10f, 100f, 24f, paint)",
            "fun a(canvas: Canvas) = canvas.nativeCanvas.drawLine(left, top, right, bottom, paint)",
            "fun a(canvas: Canvas) = canvas.nativeCanvas.drawPoints(points, 0, 8, paint)",
            "fun a() = drawIntoCanvas { it.drawLine(Offset(0f, 0f), Offset(1f, 1f), paint) }",
            // a function of the file, and of an object
            "fun drawLine(row: Int, strokeWidth: Float) {}\nfun a() = drawLine(2, strokeWidth = 3f)",
            "fun a() = ChartKit.drawLine(row, strokeWidth = 3f)",
        )
        val foreign = "import com.example.chart.Stroke\nimport com.example.chart.drawLine"
        assertEach(listOf("fun a() { Stroke(width = 2f); drawLine(row, strokeWidth = 3f) }" to emptyList()), foreign)
        // A file that imports no Stroke names one of its own package.
        assertEach(listOf("val s = Stroke(width = 2f)" to emptyList()), imports = "")
        assertEach(listOf("class Stroke(val width: Float)\nval s = Stroke(width = 2f)" to emptyList()), "import androidx.compose.ui.graphics.drawscope.*")
    }

    @Test
    fun `reads Compose's Stroke through a star import, an alias and its full name`() {
        assertEach(listOf("val s = Stroke(width = 2f)" to listOf("raw 2f")), "import androidx.compose.ui.graphics.drawscope.*")
        assertEach(listOf("val s = Line(width = 2f)" to listOf("raw 2f")), "import androidx.compose.ui.graphics.drawscope.Stroke as Line")
        assertEach(listOf("val s = androidx.compose.ui.graphics.drawscope.Stroke(2f)" to listOf("raw 2f")), "")
    }

    @Test
    fun `a long chain of widths is followed once`() {
        // test input: v0 is the drawing's width, each v(i) a share of v(i-1), and the stroke names the last
        val n = 4_000
        val chain = (1..n).joinToString("\n") { "val v$it = v${it - 1} * 2" }

        val started = System.nanoTime()
        assertEquals(emptyList(), found("fun DrawScope.a() { val v0 = size.width\n$chain\nStroke(width = v$n) }"))
        val millis = (System.nanoTime() - started) / 1_000_000

        assertTrue(millis < 2_000, "$n widths took $millis ms")
    }

    // ---- WindowInsets built from the app's own amounts (the comment's table) ----

    @Test
    fun `reports a WindowInsets built from the app's own amounts, at the amount, in every row of the issue's table`() = assertEach(
        listOf(
            "fun a() = Modifier.windowInsetsPadding(WindowInsets(top = 24))" to listOf("raw 24"),
            "fun a() = Modifier.consumeWindowInsets(WindowInsets(top = 24))" to listOf("raw 24"),
            "fun a() = Scaffold(contentWindowInsets = WindowInsets(top = 24)) {}" to listOf("raw 24"),
            "fun a() = TopAppBar(windowInsets = WindowInsets(top = 24))" to listOf("raw 24"),
            "fun a() = Modifier.windowInsetsPadding(WindowInsets(top = brandGap()))" to listOf("token brandGap()"),
            "fun a() = Modifier.windowInsetsPadding(WindowInsets(top = 24.dp))" to listOf("raw 24.dp"),
        ),
    )

    @Test
    fun `reports a WindowInsets wherever it is built, once`() = assertEach(
        listOf(
            "private fun screenInsets(): WindowInsets = WindowInsets(top = 24)" to listOf("raw 24"),
            "fun a() { val own = WindowInsets(0, 24, 0, 8); Modifier.windowInsetsPadding(own); Modifier.consumeWindowInsets(own) }" to
                listOf("raw 24", "raw 8"),
            "fun a() = Modifier.windowInsetsPadding(WindowInsets.systemBars.add(WindowInsets(top = 24)))" to listOf("raw 24"),
            "fun a() = Modifier.padding(WindowInsets(top = 24).asPaddingValues())" to listOf("raw 24"),
            "fun a() = Modifier.padding(WindowInsets(top = brandGap()).asPaddingValues())" to listOf("token brandGap()"),
            "fun a() = LazyColumn(contentPadding = WindowInsets.systemBars.add(WindowInsets(top = 24)).asPaddingValues()) {}" to listOf("raw 24"),
            "fun a() { var top = 24; WindowInsets(top = top) }" to listOf("token top"),
            "fun DrawScope.a() = WindowInsets(top = DsSpace.top.roundToPx() * 2)" to listOf("token DsSpace.top.roundToPx() * 2"),
        ),
    )

    @Test
    fun `accepts the system's insets, an empty WindowInsets and one built from tokens or insets`() = assertPass(
        "fun a() = Modifier.windowInsetsPadding(WindowInsets.systemBars)",
        "fun a() = Modifier.windowInsetsPadding(WindowInsets.systemBars.only(WindowInsetsSides.Top))",
        "fun a() = Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0)) {}",
        "fun a() = Scaffold(contentWindowInsets = WindowInsets()) {}",
        "fun a() = Scaffold(contentWindowInsets = WindowInsets(0.dp)) {}",
        "fun a() = Modifier.windowInsetsPadding(WindowInsets(top = DsSpace.top))",
        "fun a() = Modifier.windowInsetsPadding(WindowInsets.systemBars.add(WindowInsets(top = DsSpace.top)))",
        "fun a(density: Density) = WindowInsets(top = with(density) { DsSpace.top.roundToPx() })",
        "fun a(density: Density) = WindowInsets(top = with(density) { DsSpace.top.toPx().roundToInt() })",
        "fun a(bars: PaddingValues) = WindowInsets(top = bars.calculateTopPadding() + DsSpace.top)",
        "fun a(density: Density) = WindowInsets(top = WindowInsets.systemBars.getTop(density))",
        "fun a(density: Density) = WindowInsets(top = with(density) { WindowInsets.systemBars.getTop(this) + DsSpace.top.roundToPx() })",
        "fun a(top: Int) = WindowInsets(top = top)",
        "fun a() = Modifier.padding(WindowInsets(top = DsSpace.top).asPaddingValues())",
    )

    @Test
    fun `another WindowInsets is not Compose's`() {
        assertEach(listOf("fun a() = WindowInsets(top = 24)" to emptyList()), "import com.example.layout.WindowInsets")
        assertEach(listOf("fun a() = WindowInsets(top = 24)" to emptyList()), "")
        assertEach(
            listOf("class WindowInsets(val top: Int)\nfun a() = WindowInsets(top = 24)" to emptyList()),
            "import androidx.compose.foundation.layout.*",
        )
        assertEach(listOf("fun a() = WindowInsets(top = 24)" to listOf("raw 24")), "import androidx.compose.foundation.layout.*")
        assertEach(listOf("fun a() = Own(top = 24)" to listOf("raw 24")), "import androidx.compose.foundation.layout.WindowInsets as Own")
    }

    // ---- What the messages say ----

    @Test
    fun `the messages say what to write instead`() {
        val file = parse(
            "$imports\n" + """
            fun DrawScope.a() = drawLine(DsColor.line, from, to, strokeWidth = 3f)
            fun DrawScope.b() = drawLine(DsColor.line, from, to, strokeWidth = brandLine())
            fun c() = WindowInsets(top = 24)
            fun d() = WindowInsets(top = brandGap())
            fun e(imePx: Int) = WindowInsets(left = 25, top = imePx)
            fun f() = WindowInsets(0, 0, 26, brandGap())
            """.trimIndent(),
        )

        assertEquals(
            listOf(
                "Use a registry token through toPx(), or Stroke.HairlineWidth, instead of the raw stroke width '3f'",
                "Use a registry token instead of the raw inset '24' for 'top': <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload",
                "Use a registry token instead of the raw inset '25' for 'left': <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload",
                "Use a registry token instead of the raw inset '26' for 'right': <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload",
            ),
            RawValueAnalyzer.analyze(file).map { it.message },
        )
        assertEquals(
            listOf(
                "Cannot tell that 'brandLine()' is a registry token for 'strokeWidth': the rule reads this file alone and does not see what it is. Write a token through toPx(), or Stroke.HairlineWidth; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")",
                "Cannot tell that 'brandGap()' is a registry token for 'top': the rule reads this file alone and does not see what it is. Write <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")",
                "Cannot tell that 'brandGap()' is a registry token for 'bottom': the rule reads this file alone and does not see what it is. Write <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")",
            ),
            TokenUseAnalyzer.analyze(file, settings).map { it.message },
        )
    }
}
